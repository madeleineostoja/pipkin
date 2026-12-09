import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  createCodemodeExtension,
  createToolSearchExtension,
  DefaultResourceLoader,
  getAgentDir,
  SettingsManager,
  type EventBus,
} from "@earendil-works/pi-coding-agent";

const inspectionInstructions =
  "Inspect and verify only. Leave the checkout and external services unchanged. Use papercut_record only for qualifying incidental friction under its tool contract.";

export async function createChildResourceLoader(options: {
  cwd: string;
  instructions?: string;
  eventBus: EventBus;
  projectTrusted: boolean;
}) {
  const agentDir = getAgentDir();
  const settingsManager = SettingsManager.create(options.cwd, agentDir, {
    projectTrusted: options.projectTrusted,
  });
  settingsManager.applyOverrides({
    codemode: { mode: "on" },
  });

  const manifestUrl = new URL("../../../package.json", import.meta.url);
  const manifest = JSON.parse(readFileSync(manifestUrl, "utf8")) as {
    pi: { extensions: string[] };
  };
  const resourceLoader = new DefaultResourceLoader({
    cwd: options.cwd,
    agentDir,
    settingsManager,
    disabledBuiltinExtensions: ["mcp"],
    eventBus: options.eventBus,
    additionalExtensionPaths: manifest.pi.extensions.map((path) =>
      fileURLToPath(new URL(path, manifestUrl)),
    ),
    extensionFactories: [
      createCodemodeExtension({ mode: "on" }),
      createToolSearchExtension(),
    ],
    appendSystemPrompt: options.instructions
      ? [inspectionInstructions, options.instructions]
      : [inspectionInstructions],
  });
  await resourceLoader.reload({
    resolveProjectTrust: async () => options.projectTrusted,
  });
  if (resourceLoader.getExtensions().errors.length) {
    throw new Error("Worker extension bundle failed to load.");
  }
  return { agentDir, resourceLoader, settingsManager };
}
