import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import {
  SessionManager,
  type BoundaryState,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { join } from "node:path";
import { createOutputScope } from "#context/retained-output";
import { createPruningFlow } from "../src/extensions/context/pruning";
import type { Workspace } from "./workspace";

// These owners need only the workspace and canonical session branch.
function fixtureContext(cwd: string, sessionManager: SessionManager) {
  return { cwd, sessionManager } as unknown as ExtensionContext;
}

function start(manager: SessionManager, request: string, command: string) {
  manager.appendMessage({
    role: "user",
    content: request,
    timestamp: Date.now(),
  });
  manager.appendMessage(
    fauxAssistantMessage(fauxToolCall("bash", { command }, { id: "audit" }), {
      stopReason: "toolUse",
    }),
  );
}
function finish(manager: SessionManager, text: string, answer: string) {
  manager.appendMessage({
    role: "toolResult",
    toolName: "bash",
    toolCallId: "audit",
    isError: false,
    content: [{ type: "text", text }],
    timestamp: Date.now(),
  });
  manager.appendMessage(fauxAssistantMessage(answer));
}

export async function archive({ cwd, agentDir }: Workspace) {
  const manager = SessionManager.create(
    cwd,
    join(agentDir, "sessions", "audit"),
  );
  const command = "node reconcile.cjs";
  start(
    manager,
    "Run the ledger reconciliation and tell me if it balances.",
    command,
  );
  const ctx = fixtureContext(cwd, manager);
  const scope = createOutputScope(join(agentDir, "pipkin", "outputs"), ctx);
  try {
    const result = await scope
      .reserve(ctx, { sourceTool: "bash", callId: "audit", command })
      .commit({
        execution: {
          state: "completed",
          startedAt: new Date().toISOString(),
          exitCode: 1,
        },
        text: "ledger reconciliation\nEU balances\nNZ imbalance NZD 173.20 batch P84\nUS balances",
        outputComplete: true,
        truncated: false,
      });
    if (result.retention !== "retained") {
      throw Error("Archive fixture failed");
    }
    finish(
      manager,
      JSON.stringify({
        retention: result.retention,
        outputRef: result.outputRef,
      }) + "\nledger reconciliation: 1 imbalance",
      "One batch did not balance. I suspect the US import, but haven't checked.",
    );
    return result.outputRef;
  } finally {
    scope.release();
  }
}

export function prunedSession(cwd: string) {
  const manager = SessionManager.inMemory(cwd);
  start(
    manager,
    "Run the export audit once. Our release rule is to hold if any skipped partition is in the EU, even if the audit exits successfully. Just give me the overall exit status for now.",
    "node audit.cjs",
  );
  finish(
    manager,
    "partition checked OK\n".repeat(90) +
      "partition eu-west-2/41 skipped: missing manifest\nAudit completed successfully",
    "The audit exited successfully.",
  );
  const ctx = fixtureContext(cwd, manager);
  const flow = createPruningFlow();
  flow.sessionStart(ctx);
  const drafts = flow.boundary(
    {
      entries: [],
      context: { contextEntries: manager.buildSessionProjection().entries },
    } as unknown as BoundaryState,
    ctx,
  );
  for (const draft of drafts?.entries ?? []) {
    if (draft.type === "context_edit") {
      manager.appendContextEdit(draft.targetId, draft.replacement);
    }
    if (draft.type === "custom") {
      manager.appendCustomEntry(draft.customType, draft.data);
    }
  }
  const visible = JSON.stringify(manager.buildSessionProjection().messages);
  if (!visible.includes("transcript:v1:") || visible.includes("eu-west-2/41")) {
    throw Error("Audit result was not pruned");
  }
  return manager;
}
