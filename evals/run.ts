import { globSync } from "node:fs";
import { basename, resolve } from "node:path";
import { parseArgs } from "node:util";
import { SettingsManager, getAgentDir } from "@earendil-works/pi-coding-agent";
import { startVitest } from "vitest/node";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    repeat: { type: "string", default: "1" },
    model: { type: "string" },
    "retrieval-only": { type: "boolean", default: false },
  },
});
const repetitions = Number(values.repeat);
if (!Number.isSafeInteger(repetitions) || repetitions < 1) {
  throw new Error("--repeat requires a positive integer");
}
const files = globSync("evals/**/*.eval.ts").filter(
  (file) => !values["retrieval-only"] || file.endsWith(".retrieval.eval.ts"),
);
const suiteName = (path: string) => basename(path).split(".")[0];
for (const name of positionals) {
  if (!files.some((file) => suiteName(file) === name)) {
    throw new Error(`No matching evals for ${name}`);
  }
}
const selected = files.filter(
  (file) => !positionals.length || positionals.includes(suiteName(file)!),
);
if (!selected.length) {
  throw new Error("No matching evals");
}

function selectModel() {
  const pi = SettingsManager.create(process.cwd(), getAgentDir(), {
    projectTrusted: false,
  });
  const defaults = pi.getGlobalSettings();
  let provider = defaults.defaultProvider;
  let model = defaults.defaultModel;
  if (values.model !== undefined) {
    const parts = /^([^/\s]+)\/(\S+)$/.exec(values.model);
    if (!parts) {
      throw new Error("Use --model <provider>/<model>");
    }
    [, provider, model] = parts;
  }
  if (!provider || !model) {
    throw new Error(
      "Configure a default provider and model in Pi or pass --model <provider>/<model>",
    );
  }
  return {
    provider,
    model,
    thinking:
      pi.getModelThinkingLevel(provider, model) ?? pi.getDefaultThinkingLevel(),
  };
}
const options = {
  repetitions,
  directory: resolve("tmp/evals", new Date().toISOString()),
  model: selected.some((file) => file.endsWith(".live.eval.ts"))
    ? selectModel()
    : undefined,
};
declare module "vitest" {
  interface ProvidedContext {
    evalOptions: typeof options;
  }
}
const vitest = await startVitest("test", selected, {
  config: "evals/config.ts",
  watch: false,
  provide: { evalOptions: options },
});
await vitest.close();
