import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function createGitWorktrees() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pipkin-history-")));
  const first = join(root, "first");
  const second = join(root, "second");
  const agentDir = join(root, "agent");
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, stdio: "pipe" });
  git(root, "init", "-q", first);
  git(
    first,
    "-c",
    "user.name=Pipkin",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "-qm",
    "Initial",
    "--allow-empty",
  );
  git(first, "worktree", "add", "-q", "--detach", second);
  return {
    root,
    first,
    second,
    agentDir,
    git,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}
