import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { gitCommonDir, gitPrimaryWorktreeRoot } from "#lib/git";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

export type Scenario = {
  id: string;
  prompt: string;
  followUp?: string;
  workspaceHint?: string;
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
  // Vitest runs each suite serially in its own fork. Sandbox and helper
  // subprocesses inherit this environment, not the caller's API keys.
  const previous = { ...process.env };
  const home = homedir();
  try {
    for (const key of Object.keys(process.env)) {
      delete process.env[key];
    }
    Object.assign(process.env, {
      PATH: previous.PATH,
      HOME: root,
      TMPDIR: root,
      GIT_CONFIG_NOSYSTEM: "1",
      PI_CODING_AGENT_DIR: agentDir,
      PLAYWRIGHT_BROWSERS_PATH:
        previous.PLAYWRIGHT_BROWSERS_PATH ??
        (process.platform === "darwin"
          ? join(home, "Library/Caches/ms-playwright")
          : join(
              previous.XDG_CACHE_HOME ?? join(home, ".cache"),
              "ms-playwright",
            )),
    });
    mkdirSync(agentDir);
    mkdirSync(cwd);
    execFileSync("git", ["init", "-q", "--template="], {
      cwd,
    });
    // Git environment overrides must never redirect History or Papercuts to a personal checkout.
    if (
      (await gitPrimaryWorktreeRoot(cwd)) !== cwd ||
      realpathSync(await gitCommonDir(cwd)) !== join(cwd, ".git")
    ) {
      throw new Error("Fixture Git identity mismatch");
    }
    for (const [name, content] of Object.entries(files)) {
      const path = resolve(cwd, name);
      if (!path.startsWith(cwd + "/")) {
        throw new Error("Fixture file outside repository");
      }
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content);
    }
    return await run({ cwd, agentDir });
  } finally {
    for (const key of Object.keys(process.env)) {
      delete process.env[key];
    }
    Object.assign(process.env, previous);
    rmSync(root, { recursive: true, force: true });
  }
}
