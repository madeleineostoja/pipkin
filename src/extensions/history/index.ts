import {
  getAgentDir,
  type ExtensionAPI,
} from "@earendil-works/pi-coding-agent";
import { existsSync } from "node:fs";
import { gitProjectKey } from "#lib/git";
import { handleHistoryCommand } from "./command.ts";
import { registerHistoryTools } from "./tools.ts";
import { projectEntryType } from "./transcript.ts";

export default function (pi: ExtensionAPI): void {
  const agentDir = getAgentDir();
  registerHistoryTools(pi, agentDir);
  pi.registerCommand("history", {
    description: "Report project History storage or rebuild its index",
    handler: (args, ctx) => handleHistoryCommand(agentDir, args, ctx),
  });
  pi.on("session_start", async (_event, ctx) => {
    const manager = ctx.sessionManager;
    const header = manager.getHeader();
    const file = manager.getSessionFile();
    // Only label a new conversation. Older files are read as-is.
    if (!header || !file || existsSync(file)) {
      return;
    }
    const project = await gitProjectKey(header.cwd);
    if (project) {
      pi.appendEntry(projectEntryType, {
        project,
        sessionId: header.id,
        cwd: header.cwd,
      });
    }
  });
}
