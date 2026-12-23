import { createHash } from "node:crypto";
import {
  CURRENT_SESSION_VERSION,
  type ContextEditEntry,
  type SessionEntry,
  type SessionHeader,
} from "@earendil-works/pi-coding-agent";
import { boundedPreview, parseOutputReference } from "#context/retained-output";

export const projectEntryType = "pipkin:history-project:v1";
export type HistoryScope = "project" | "global";
const sourceIdPattern = /^[a-zA-Z0-9_-]{1,128}$/;
const evidenceBytes = 12 * 1024;

export type Transcript = {
  header: SessionHeader;
  entries: SessionEntry[];
  byId: Map<string, SessionEntry>;
  tips: string[];
};

export function parseTranscript(text: string): Transcript | undefined {
  // Never silently skip a broken line: it could have been an omission.
  const [header, ...entries] = text
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line));
  if (
    header?.type !== "session" ||
    !sourceIdPattern.test(header.id ?? "") ||
    typeof header.id !== "string" ||
    typeof header.cwd !== "string" ||
    typeof header.timestamp !== "string" ||
    ![2, CURRENT_SESSION_VERSION].includes(header.version)
  ) {
    return undefined;
  }

  const byId = new Map<string, SessionEntry>();
  const tips = new Set<string>();
  for (const entry of entries) {
    if (
      !entry ||
      typeof entry.type !== "string" ||
      entry.type === "session" ||
      typeof entry.id !== "string" ||
      !sourceIdPattern.test(entry.id) ||
      byId.has(entry.id) ||
      (entry.parentId !== null && !byId.has(entry.parentId)) ||
      (entry.type === "context_edit" &&
        (typeof entry.targetId !== "string" ||
          (entry.replacement !== null &&
            !("content" in (entry.replacement ?? {})))))
    ) {
      return undefined;
    }
    byId.set(entry.id, entry);
    tips.delete(entry.parentId);
    tips.add(entry.id);
  }
  return { header, entries, byId, tips: [...tips] };
}

export function branchPath(transcript: Transcript, tip: string) {
  const path: SessionEntry[] = [];
  let entry = transcript.byId.get(tip);
  while (entry) {
    path.push(entry);
    entry =
      entry.parentId === null ? undefined : transcript.byId.get(entry.parentId);
  }
  return path.reverse();
}

export function recordedProject(
  transcript: Pick<Transcript, "header" | "entries">,
) {
  for (let i = transcript.entries.length - 1; i >= 0; i--) {
    const entry = transcript.entries[i];
    if (entry?.type !== "custom" || entry.customType !== projectEntryType) {
      continue;
    }
    const data = entry.data as
      | { sessionId?: unknown; project?: unknown; cwd?: unknown }
      | undefined;
    // Pi copies native entries into a fork with a new session ID. Only
    // inherit a project marker when the fork retained its source checkout.
    if (
      typeof data?.project === "string" &&
      (data.sessionId === transcript.header.id ||
        (transcript.header.parentSession && data.cwd === transcript.header.cwd))
    ) {
      return data.project;
    }
  }
  return undefined;
}

type Role = "user" | "assistant" | "toolResult" | "bashExecution";

export type EvidenceEntry = {
  id: string;
  role: Role;
  timestamp: string;
  text: string;
  dialogue: string;
  calls: boolean;
  startsExchange: boolean;
  truncated: boolean;
  outputReferences: string[];
};

function textBlocks(content: unknown, hidden?: Set<string>): string {
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }
  return content
    .map((block) => {
      if (block?.type === "text" && typeof block.text === "string") {
        return block.text;
      }
      if (
        hidden &&
        block?.type === "toolCall" &&
        !(block.name === "codemode" && hidden.has(block.id)) &&
        typeof block.name === "string"
      ) {
        return block.name === "history_search" || block.name === "history_read"
          ? ""
          : `Tool call: ${block.name} ${JSON.stringify(block.arguments ?? {})}`;
      }
      return "";
    })
    .filter(Boolean)
    .join("\n");
}

function outputReferences(text: string): string[] {
  return [
    ...new Set(
      (text.match(/\bout:v1:[a-f0-9-]+:[a-f0-9-]+\b/g) ?? []).filter((ref) =>
        parseOutputReference(ref),
      ),
    ),
  ].slice(0, 8);
}

/** Keep the whole branch's dialogue, not the compacted prefix sent to the model. */
export function branchEvidence(path: SessionEntry[]): EvidenceEntry[] {
  const edits = new Map<string, ContextEditEntry["replacement"]>();
  for (const entry of path) {
    if (entry.type === "context_edit") {
      edits.set(entry.targetId, entry.replacement);
    }
  }
  const hidden = new Set<string>();
  for (const entry of path) {
    if (
      entry.type !== "message" ||
      entry.message?.role !== "toolResult" ||
      entry.message.toolName !== "codemode" ||
      entry.message.usage ||
      entry.message.nestedCalls?.complete === false
    ) {
      continue;
    }
    const calls = (entry.message.details as { calls?: unknown } | undefined)
      ?.calls;
    if (
      Array.isArray(calls) &&
      calls.length &&
      calls.every(
        (c) => c?.name === "history_search" || c?.name === "history_read",
      )
    ) {
      hidden.add(entry.message.toolCallId);
    }
  }
  let pendingUser = false;
  return path.flatMap((entry) => {
    if (
      entry.type !== "message" ||
      !entry.message ||
      edits.get(entry.id) === null
    ) {
      return [];
    }
    const message = entry.message;
    const role = message.role;
    if (
      role !== "user" &&
      role !== "assistant" &&
      role !== "toolResult" &&
      role !== "bashExecution"
    ) {
      return [];
    }
    if (role === "bashExecution" && message.excludeFromContext) {
      return [];
    }
    if (
      role === "toolResult" &&
      ((message.toolName === "codemode" && hidden.has(message.toolCallId)) ||
        message.toolName === "history_search" ||
        message.toolName === "history_read")
    ) {
      return [];
    }
    const content =
      edits.get(entry.id)?.content ??
      (role === "bashExecution"
        ? `Command: ${message.command}\n${message.output}`
        : message.content);
    const text = textBlocks(content, hidden);
    const prose =
      role === "assistant" || role === "user" ? textBlocks(content) : "";
    // A visible image-only turn still separates the surrounding work.
    if (role === "user") {
      pendingUser = true;
    }
    if (!text.trim()) {
      return [];
    }
    const startsExchange = pendingUser;
    pendingUser = false;
    return [
      {
        startsExchange,
        id: entry.id,
        role,
        timestamp: typeof entry.timestamp === "string" ? entry.timestamp : "",
        ...boundedPreview(text, evidenceBytes),
        dialogue: boundedPreview(prose, evidenceBytes).text,
        calls: role === "assistant" && text !== prose,
        outputReferences: role === "toolResult" ? outputReferences(text) : [],
      },
    ];
  });
}

export function exchanges(entries: EvidenceEntry[]) {
  const groups: EvidenceEntry[][] = [];
  for (const entry of entries) {
    if (!groups.length || entry.startsExchange) {
      groups.push([]);
    }
    groups.at(-1)!.push(entry);
  }
  return groups.map((items) => ({ items, key: evidenceDigest(items) }));
}

function evidenceDigest(entry: EvidenceEntry[]): string {
  return createHash("sha256").update(JSON.stringify(entry)).digest("hex");
}

export function evidenceReference(
  source: string,
  tip: string,
  entry: EvidenceEntry,
  key: string,
  scope: HistoryScope,
) {
  return (
    (scope === "global" ? "history:global:v1:" : "history:v1:") +
    Buffer.from(JSON.stringify([source, tip, entry.id, key])).toString(
      "base64url",
    )
  );
}

export function evidencePointer(reference: string) {
  const match = /^history:(global:)?v1:([a-zA-Z0-9_-]{1,700})$/.exec(reference);
  if (!match) {
    return undefined;
  }
  try {
    const decoded: unknown = JSON.parse(
      Buffer.from(match[2]!, "base64url").toString("utf8"),
    );
    if (
      !Array.isArray(decoded) ||
      decoded.length !== 4 ||
      !decoded
        .slice(0, 3)
        .every((id) => typeof id === "string" && sourceIdPattern.test(id)) ||
      typeof decoded[3] !== "string" ||
      !/^[a-f0-9]{64}$/.test(decoded[3])
    ) {
      return undefined;
    }
    const [source, tip, entry, digest] = decoded as [
      string,
      string,
      string,
      string,
    ];
    const scope: HistoryScope = match[1] ? "global" : "project";
    return { source, tip, entry, digest, scope };
  } catch {
    return undefined;
  }
}
