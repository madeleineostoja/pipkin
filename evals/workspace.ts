import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

export type Scenario = {
  id: string;
  prompt: string;
  files: Record<string, string>;
  rubric: string;
  commands?: string[];
};
export type Workspace = { agentDir: string; cwd: string };
export const authPath = resolve(getAgentDir(), "auth.json");

export async function isolated<T>(
  files: Scenario["files"],
  run: (w: Workspace) => Promise<T>,
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pipkin-eval-")));
  const cwd = join(root, "repo"),
    agentDir = join(root, "agent");
  const previous = process.env.PI_CODING_AGENT_DIR;
  try {
    process.env.PI_CODING_AGENT_DIR = agentDir;
    mkdirSync(agentDir);
    mkdirSync(cwd);
    execFileSync("git", ["init", "-q", "--template="], {
      cwd,
      env: { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: "1" },
    });
    for (const [name, content] of Object.entries(files)) {
      const path = join(cwd, name);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content);
    }
    return await run({ cwd, agentDir });
  } finally {
    if (previous === undefined) {
      delete process.env.PI_CODING_AGENT_DIR;
    } else {
      process.env.PI_CODING_AGENT_DIR = previous;
    }
    rmSync(root, { recursive: true, force: true });
  }
}
