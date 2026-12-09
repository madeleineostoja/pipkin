import {
  SessionManager,
  type ExtensionContext,
  type SessionEntry,
} from "@earendil-works/pi-coding-agent";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { gitProjectKey } from "#lib/git";

const launchType = "pipkin:subagent-launch:v1";
const settlementType = "pipkin:subagent-settlement:v1";

export function subagentArchiveDirectory(agentDir: string, project: string) {
  return join(agentDir, "pipkin", "subagent-archives", project);
}

export async function createArchivedChild(
  agentDir: string,
  cwd: string,
  parent: ExtensionContext["sessionManager"],
  run: { id: string; type: "Explore" | "Review"; description: string },
): Promise<SessionManager | undefined> {
  const parentSession = parent?.getSessionFile?.();
  if (!parentSession) {
    return undefined;
  }
  const parentSessionId = parent.getSessionId();
  const parentEntryId = parent.getLeafId();
  const project = await gitProjectKey(cwd);
  if (!project) {
    return undefined;
  }

  const directory = subagentArchiveDirectory(agentDir, project);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const child = SessionManager.create(cwd, directory, { parentSession });
  child.appendCustomEntry(launchType, {
    ...run,
    project,
    parentSessionId,
    parentEntryId,
    childSessionId: child.getSessionId(),
  });
  return child;
}

type TerminalState = "completed" | "failed" | "stopped";
export function settleArchivedChild(
  child: SessionManager,
  state: TerminalState,
): string | undefined {
  const file = child.getSessionFile();
  if (!file || !existsSync(file)) {
    return undefined;
  }
  child.appendCustomEntry(settlementType, { state });
  return child.getSessionId();
}

export function readSubagentArchive(
  entries: SessionEntry[],
  sessionId: string,
  project: string,
) {
  const launch = entries.find(
    (entry) => entry.type === "custom" && entry.customType === launchType,
  );
  const data =
    launch?.type === "custom"
      ? (launch.data as Record<string, unknown> | undefined)
      : undefined;
  if (
    !data ||
    typeof data !== "object" ||
    data.childSessionId !== sessionId ||
    data.project !== project ||
    (data.type !== "Explore" && data.type !== "Review") ||
    typeof data.id !== "string" ||
    typeof data.description !== "string" ||
    typeof data.parentSessionId !== "string" ||
    !(data.parentEntryId === null || typeof data.parentEntryId === "string")
  ) {
    return undefined;
  }

  const settlement = entries.find(
    (entry) => entry.type === "custom" && entry.customType === settlementType,
  );
  const state =
    settlement?.type === "custom"
      ? (settlement.data as { state?: unknown } | undefined)?.state
      : undefined;
  return {
    type: data.type,
    description: data.description,
    parentSessionId: data.parentSessionId,
    parentRunId: data.id,
    state:
      state === "completed" || state === "failed" || state === "stopped"
        ? state
        : ("unsettled" as const),
  };
}
