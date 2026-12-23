import { fuse, similarities } from "./semantic.ts";
import { join } from "node:path";
import { gitProjectKey } from "#lib/git";
import { openIndex, withIndexFiles, type HistoryIndex } from "./index-store.ts";
import {
  candidates,
  fileStamp,
  legacyProjectResolver,
  loadSource,
  type Candidate,
  type Source,
} from "./sources.ts";
import {
  branchEvidence,
  branchPath,
  exchanges,
  type EvidenceEntry,
  evidencePointer,
  evidenceReference,
  type HistoryScope,
  recordedProject,
} from "./transcript.ts";
import { boundedPreview } from "#context/retained-output";

export type HistoryLocation = {
  cwd: string;
  agentDir: string;
  sessionDir?: string;
  activeFile?: string;
};

type SearchOptions = {
  limit?: number;
  signal?: AbortSignal;
  purpose?: string;
  scope?: HistoryScope;
};

function provenance(source: Source) {
  const { header, tips } = source.transcript;
  return {
    source: header.id,
    checkout: boundedPreview(header.cwd, 1024).text,
    startedAt: boundedPreview(header.timestamp, 64).text,
    ...(tips.length > 1 ? { selectedBranch: "unknown" as const } : {}),
  };
}

export async function createHistory(location: HistoryLocation) {
  return new History(location, await gitProjectKey(location.cwd));
}

function highlights(items: EvidenceEntry[], anchor: EvidenceEntry) {
  const dialogue = items.filter((item) => item.dialogue);
  return [
    ...new Set([
      dialogue[0],
      dialogue.at(-1),
      anchor.dialogue ? anchor : undefined,
    ]),
  ].filter((item): item is EvidenceEntry => !!item);
}

function selection(
  groups: ReturnType<typeof exchanges>,
  current: number,
  anchor: EvidenceEntry,
) {
  const items = groups[current]!.items;
  const before = groups[current - 1]?.items
    .filter((item) => item.dialogue)
    .at(-1);
  const after = groups[current + 1]?.items.find((item) => item.dialogue);
  const chosen = new Set(
    [anchor, ...highlights(items, anchor), before, after].filter(
      (item): item is EvidenceEntry => !!item,
    ),
  );
  for (const item of items
    .filter((item) => item.outputReferences.length)
    .concat(items.filter((item) => item.dialogue))) {
    if (chosen.size >= 7) {
      break;
    }
    chosen.add(item);
  }
  return chosen;
}

class History {
  readonly directory: string;
  constructor(
    private readonly location: HistoryLocation,
    private readonly project?: string,
  ) {
    this.directory = join(location.agentDir, "pipkin", "history", "global");
  }

  private async withIndex<T>(
    scope: HistoryScope,
    signal: AbortSignal | undefined,
    action: (index: HistoryIndex) => T | Promise<T>,
  ) {
    if (scope !== "global" && !this.project) {
      throw new Error(
        'Project History requires a local Git worktree. Use scope: "global" to search outside Git.',
      );
    }
    return withIndexFiles(this.directory, signal, async () => {
      const index = openIndex(
        this.directory,
        scope === "global" ? undefined : this.project,
      );
      try {
        await this.refresh(index, signal);
        signal?.throwIfAborted();
        return await action(index);
      } finally {
        index.close();
      }
    });
  }

  private async refresh(index: HistoryIndex, signal?: AbortSignal) {
    const seen = new Set<string>();
    const resolveLegacyProject = legacyProjectResolver();
    const update = async (candidate: Candidate) => {
      signal?.throwIfAborted();
      if (seen.has(candidate.path)) {
        return;
      }
      seen.add(candidate.path);
      const prior = index.source(candidate.path);
      const stamp = await fileStamp(candidate.path);
      if (prior && stamp === prior.stamp) {
        // A legacy transcript can change projects without a change to its file.
        if (prior.legacyCwd !== null) {
          const project = await resolveLegacyProject(prior.legacyCwd);
          if (project !== prior.project) {
            index.setProject(candidate.path, project);
          }
        }
        return;
      }
      const source = stamp ? await loadSource(candidate, stamp) : undefined;
      if (source) {
        const project = recordedProject(source.transcript);
        const cwd = source.transcript.header.cwd;
        index.replace(
          source,
          project ?? (await resolveLegacyProject(cwd)),
          project === undefined ? cwd : null,
        );
      } else if (prior) {
        index.remove(prior.path);
      }
    };
    for await (const candidate of candidates(
      this.location.agentDir,
      this.location.sessionDir,
      this.location.activeFile,
    )) {
      await update(candidate);
    }
    // A custom directory previously seen from another session can still be
    // eligible, but its original source must still exist.
    for (const prior of index.sources()) {
      await update(prior);
    }
    index.pruneVectors();
  }

  async search(
    query: string,
    { limit = 6, signal, purpose, scope = "project" }: SearchOptions = {},
  ) {
    if (purpose !== undefined && (!purpose.trim() || purpose.length > 512)) {
      throw new Error(
        "Purpose must contain 1–512 characters and cannot be blank.",
      );
    }
    const terms = query.match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];
    if (
      query.length > 256 ||
      !terms.length ||
      terms.length > 20 ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 12
    ) {
      throw new Error("Supply 1–20 search terms and a result limit of 1–12.");
    }
    const expression = terms.map((term) => `"${term}"`).join(" AND ");
    let semantic: Awaited<ReturnType<typeof similarities>> | undefined;
    if (purpose) {
      try {
        const inputs = await this.withIndex(scope, signal, (index) =>
          index.inputs(),
        );
        semantic = await similarities(purpose, inputs, signal);
      } catch {
        signal?.throwIfAborted();
      }
    }
    signal?.throwIfAborted();
    // Refresh after inference: only current inputs can accept cached vectors or contribute matches.
    return this.withIndex(scope, signal, async (index) => {
      const count = limit * 4 + 1;
      const lexical = index.search(expression, count);
      let rows = lexical;
      if (semantic) {
        try {
          index.commitVectors(semantic.vectors);
          rows = fuse(
            lexical,
            index.semanticCandidates(),
            semantic.scores,
            count,
          );
        } catch {
          semantic = undefined;
        }
      }
      const results = [];
      let source: Source | undefined;
      let lastPath: string | undefined;
      let lastTip: string | undefined;
      let groups: ReturnType<typeof exchanges> = [];
      for (const row of rows) {
        signal?.throwIfAborted();
        if (row.path !== lastPath) {
          const candidate = index.source(row.path);
          source = candidate
            ? await loadSource(candidate, candidate.stamp)
            : undefined;
          lastPath = row.path;
          lastTip = undefined;
        }
        if (
          !source ||
          index.bySession(source.transcript.header.id)?.path !== row.path ||
          !source.transcript.tips.includes(row.tip)
        ) {
          continue;
        }
        if (row.tip !== lastTip) {
          groups = exchanges(
            branchEvidence(branchPath(source.transcript, row.tip)),
          );
          lastTip = row.tip;
        }
        const group = groups.find((group) => group.key === row.digest);
        const entry = group?.items.find((item) => item.id === row.entry);
        if (!group || !entry) {
          continue;
        }
        const session = source.transcript.header.id;
        results.push({
          ...provenance(source),
          branch: row.tip,
          timestamp: entry.timestamp,
          role: entry.role,
          reference: evidenceReference(
            source.transcript.header.id,
            row.tip,
            entry,
            group.key,
            scope,
          ),
          kind: row.kind,
          // Exchange-wide matches have no single attributed snippet.
          excerpt: boundedPreview(
            row.kind === "discussion" || row.kind === "semantic"
              ? entry.dialogue
              : row.excerpt,
            768,
          ).text,
          dialogue: highlights(group.items, entry)
            .sort((a, b) => group.items.indexOf(a) - group.items.indexOf(b))
            .map((item) => ({
              role: item.role,
              timestamp: item.timestamp,
              reference: evidenceReference(
                session,
                row.tip,
                item,
                group.key,
                scope,
              ),
              text: boundedPreview(item.dialogue, 512).text,
              truncated:
                item.truncated || Buffer.byteLength(item.dialogue) > 512,
            })),
        });
        if (results.length > limit) {
          break;
        }
      }
      return {
        scope,
        mode: semantic ? "hybrid" : purpose ? "lexical_fallback" : "lexical",
        results: results.slice(0, limit),
        truncated: results.length > limit || rows.length > limit * 4,
      };
    });
  }

  async inspect(reference: string, radius?: number, signal?: AbortSignal) {
    const pointer = evidencePointer(reference);
    if (!pointer) {
      return undefined;
    }
    if (
      radius !== undefined &&
      (!Number.isInteger(radius) || radius < 0 || radius > 3)
    ) {
      throw new Error("Radius must be 0–3.");
    }
    return this.withIndex(pointer.scope, signal, async (index) => {
      const candidate = index.bySession(pointer.source);
      const source =
        candidate && (await loadSource(candidate, candidate.stamp));
      if (!source || source.transcript.header.id !== pointer.source) {
        return undefined;
      }
      const tip = pointer.tip;
      if (!source.transcript.tips.includes(tip)) {
        return undefined;
      }
      const path = branchPath(source.transcript, tip);
      const entries = branchEvidence(path);
      const groups = exchanges(entries);
      const current = groups.findIndex((group) => group.key === pointer.digest);
      const center = groups[current]?.items.find(
        (item) => item.id === pointer.entry,
      );
      if (!center) {
        return undefined;
      }
      const anchor = entries.indexOf(center);
      const chosen =
        radius === undefined
          ? selection(groups, current, center)
          : new Set(
              entries.slice(Math.max(0, anchor - radius), anchor + radius + 1),
            );
      return {
        provenance: {
          ...provenance(source),
          branch: tip,
        },
        omitted: groups[current]!.items.filter((item) => !chosen.has(item))
          .length,
        exchange: groups.flatMap(({ key, items }) =>
          items
            .filter((item) => chosen.has(item))
            .map((entry) => {
              const text =
                radius === undefined && entry !== center && entry.dialogue
                  ? entry.dialogue
                  : entry.text;
              return {
                id: entry.id,
                role: entry.role,
                timestamp: entry.timestamp,
                outputReferences: entry.outputReferences,
                text: boundedPreview(text, 2400).text,
                truncated:
                  entry.truncated ||
                  text !== entry.text ||
                  Buffer.byteLength(text) > 2400,
                adjacent: key !== pointer.digest,
                reference: evidenceReference(
                  pointer.source,
                  tip,
                  entry,
                  key,
                  pointer.scope,
                ),
              };
            }),
        ),
        throughResult: path.slice(
          0,
          path.findIndex((entry) => entry.id === center.id) + 1,
        ),
        outputReferences: center.outputReferences,
      };
    });
  }
}
