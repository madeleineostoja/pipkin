import {
  getAgentDir,
  type ExtensionAPI,
} from "@earendil-works/pi-coding-agent";
import { loadPipkinConfig } from "#lib/config";
import { registerSessionNaming } from "./session-naming.js";
import { registerWelcome } from "./welcome.js";

export default function (pi: ExtensionAPI): void {
  const agentDir = getAgentDir();
  const config = loadPipkinConfig(agentDir);

  registerWelcome(pi, config.config.nickname);
  registerSessionNaming(pi);
}
