import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { gitProjectKey } from "#lib/git";
import { subagentArchiveDirectory } from "#subagents/archive";
import {
  indexBytes,
  openIndex,
  resetIndex,
  withIndexFiles,
  type HistoryIndex,
} from "./index-store.ts";
import {
  candidates,
  fileStat,
  sourceLoader,
  type Candidate,
  type Source,
} from "./sources.ts";
import {
  branchEvidence,
  branchPath,
  evidenceDigest,
  evidencePointer,
  evidenceReference,
} from "./transcript.ts";
import { boundedPreview } from "#context/retained-output";

export type HistoryLocation = {
  cwd: string;
  agentDir: string;
  sessionDir?: string;
  activeFile?: string;
};

function projectDirectory(agentDir: string, project: string) {
  return join(agentDir, "pipkin", "history", project);
}

function provenance(source: Source) {
  const { header, tips } = source.transcript;
  return {
    source: header.id,
    checkout: boundedPreview(header.cwd, 1024).text,
    startedAt: boundedPreview(header.timestamp, 64).text,
    kind: source.child?.type ?? "session",
    ...(source.child && {
      description: boundedPreview(source.child.description, 512).text,
      state: source.child.state,
      parentSession: boundedPreview(source.child.parentSessionId, 128).text,
      parentRun: boundedPreview(source.child.parentRunId, 128).text,
    }),
    ...(tips.length > 1 ? { selectedBranch: "unknown" as const } : {}),
  };
}

export async function createHistory(location: HistoryLocation) {
  const project = await gitProjectKey(location.cwd);
  if (!project) {
    throw new Error("Project History requires a local Git worktree.");
  }
  return new ProjectHistory(location, project);
}

type LoadSource = ReturnType<typeof sourceLoader>;
type IndexActivity = {
  index: HistoryIndex;
  load: LoadSource;
  refresh: () => Promise<void>;
};

export class ProjectHistory {
  readonly directory: string;
  constructor(
    private readonly location: HistoryLocation,
    private readonly project: string,
  ) {
    this.directory = projectDirectory(location.agentDir, project);
  }

  private async withIndex<T>(
    action: (activity: IndexActivity) => Promise<T>,
    signal?: AbortSignal,
  ) {
    return withIndexFiles(this.directory, signal, async () => {
      const index = openIndex(this.directory);
      try {
        const load = sourceLoader(this.project);
        const refresh = () => this.refresh(index, load, signal);
        return await action({ index, load, refresh });
      } finally {
        index.close();
      }
    });
  }

  private async refresh(
    index: HistoryIndex,
    load: LoadSource,
    signal?: AbortSignal,
  ) {
    const seen = new Set<string>();
    const update = async (candidate: Candidate) => {
      signal?.throwIfAborted();
      if (seen.has(candidate.path)) {
        return;
      }
      seen.add(candidate.path);
      const prior = index.source(candidate.path);
      const stamp = (await fileStat(candidate.path))?.stamp;
      if (prior && stamp === prior.stamp && prior.kind === candidate.kind) {
        return;
      }
      let ineligible = false;
      const source = stamp
        ? await load(candidate, () => {
            ineligible = true;
          })
        : undefined;
      if (source) {
        index.replace(source);
      } else if (
        ineligible &&
        stamp &&
        (await fileStat(candidate.path))?.stamp === stamp
      ) {
        index.ignore(candidate, stamp);
      } else if (prior) {
        index.remove(prior.path);
      }
    };
    for await (const candidate of candidates(
      this.location.agentDir,
      this.project,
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
  }

  async search(query: string, limit = 6, signal?: AbortSignal) {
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
    return this.withIndex(async ({ index, load, refresh }) => {
      await refresh();
      const rows = index.search(expression, limit * 4 + 1);
      const results = [];
      let source: Source | undefined;
      let lastPath: string | undefined;
      let lastTip: string | undefined;
      let entries: ReturnType<typeof branchEvidence> = [];
      for (const row of rows) {
        signal?.throwIfAborted();
        if (row.path !== lastPath) {
          const candidate = index.source(row.path);
          source = candidate?.session ? await load(candidate) : undefined;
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
          entries = branchEvidence(branchPath(source.transcript, row.tip));
          lastTip = row.tip;
        }
        const entry = entries.find(
          (item) =>
            item.id === row.entry && evidenceDigest(item) === row.digest,
        );
        if (!entry) {
          continue;
        }
        results.push({
          ...provenance(source),
          branch: row.tip,
          timestamp: entry.timestamp,
          role: entry.role,
          reference: evidenceReference(
            source.transcript.header.id,
            row.tip,
            entry,
          ),
          excerpt: boundedPreview(row.excerpt, 768).text,
        });
        if (results.length > limit) {
          break;
        }
      }
      return {
        results: results.slice(0, limit),
        truncated: results.length > limit || rows.length > limit * 4,
      };
    }, signal);
  }

  async inspect(reference: string, radius = 2, signal?: AbortSignal) {
    const pointer = evidencePointer(reference);
    if (!pointer) {
      return undefined;
    }
    if (!Number.isInteger(radius) || radius < 0 || radius > 3) {
      throw new Error("Radius must be 0–3.");
    }
    return this.withIndex(async ({ index, load, refresh }) => {
      let candidate = index.bySession(pointer.source);
      if (!candidate) {
        await refresh();
        candidate = index.bySession(pointer.source);
      }
      const source = candidate && (await load(candidate));
      if (!source || source.transcript.header.id !== pointer.source) {
        return undefined;
      }
      const tip =
        pointer.tip ??
        (source.transcript.tips.length === 1
          ? source.transcript.tips[0]
          : undefined);
      if (!tip || !source.transcript.tips.includes(tip)) {
        return undefined;
      }
      const path = branchPath(source.transcript, tip);
      const entries = branchEvidence(path);
      const anchor = pointer.entry
        ? entries.findIndex(
            (entry) =>
              entry.id === pointer.entry &&
              evidenceDigest(entry) === pointer.digest,
          )
        : entries.length - 1;
      if (anchor < 0) {
        return undefined;
      }
      const center = entries[anchor]!;
      return {
        provenance: {
          ...provenance(source),
          branch: tip,
        },
        exchange: entries
          .slice(Math.max(0, anchor - radius), anchor + radius + 1)
          .map((entry) => ({
            ...entry,
            ...boundedPreview(entry.text, 2400),
            truncated: entry.truncated || Buffer.byteLength(entry.text) > 2400,
            reference: evidenceReference(pointer.source, tip, entry),
          })),
        throughResult: path.slice(
          0,
          path.findIndex((entry) => entry.id === center.id) + 1,
        ),
        outputReferences: center.outputReferences,
      };
    }, signal);
  }

  async reset() {
    await resetIndex(this.directory);
  }

  async status() {
    const { agentDir } = this.location;
    const captures = join(agentDir, "pipkin", "outputs");
    const archive = subagentArchiveDirectory(agentDir, this.project);
    const [indexedBytes, archiveBytes, captureDirectories] = await Promise.all([
      indexBytes(this.directory),
      bytesIn(archive),
      readdir(captures, { withFileTypes: true }).catch(() => []),
    ]);
    let captureBytes = 0;
    for (const entry of captureDirectories) {
      if (entry.isDirectory()) {
        captureBytes += await bytesIn(join(captures, entry.name));
      }
    }
    return {
      indexedBytes,
      archiveBytes,
      captureBytes,
    };
  }
}

async function bytesIn(directory: string) {
  let bytes = 0;
  for (const entry of await readdir(directory, { withFileTypes: true }).catch(
    () => [],
  )) {
    if (entry.isFile()) {
      bytes += (await fileStat(join(directory, entry.name)))?.size ?? 0;
    }
  }
  return bytes;
}
