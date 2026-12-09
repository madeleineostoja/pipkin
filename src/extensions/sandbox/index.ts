import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createRetainedBashDefinition } from "./execution.ts";
import { registerSandboxCommand } from "./command.js";
import { createSandboxDenialRecorder } from "./denials.js";
import { createSandboxSessionController } from "./lifecycle.js";
import { createSandboxSessionState } from "./state.js";
import { createSandboxToolGate } from "./tool-gate.js";

export default function (pi: ExtensionAPI): void {
  const supportedMac = process.platform === "darwin";
  const state = createSandboxSessionState();
  const denials = createSandboxDenialRecorder();
  const session = createSandboxSessionController({
    state,
    denials,
    supportedMac,
    host: pi.events,
  });

  registerSandboxCommand({ pi, state, denials, supportedMac });
  pi.on("session_start", async (event, ctx) => {
    const started = await session.sessionStart(event, ctx);
    pi.registerTool(
      createRetainedBashDefinition(pi.events, ctx.cwd, started.runtime),
    );
  });
  pi.on("session_shutdown", async (_event, ctx) => {
    await session.sessionShutdown(ctx);
  });
  pi.on("tool_call", createSandboxToolGate({ state, denials, supportedMac }));
}
