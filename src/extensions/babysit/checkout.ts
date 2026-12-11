import { existsSync, lstatSync, readFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import type { Call } from "./github";
import { CommandError } from "./github";
import type { Snapshot } from "./state";

function repoFromRemote(url: string): string | undefined {
  return /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([a-z\d][a-z\d-]*\/[a-z\d_.-]+?)(?:\.git)?\/?$/i
    .exec(url)?.[1]
    .toLowerCase();
}

function obstructsCheckout(root: string, path: string): boolean {
  const parts = path.split("/");
  let current = root;
  for (const [index, part] of parts.entries()) {
    current = join(current, part);
    const stat = lstatSync(current, { throwIfNoEntry: false });
    if (!stat) {
      return false;
    }
    if (!stat.isDirectory() || index === parts.length - 1) {
      return true;
    }
  }
  return false;
}

export type RebaseIdentity = { from: string; onto: string };

export type CheckoutIdentity = {
  branch: string;
  head: string;
  rebasing: boolean;
};

export class Checkout {
  constructor(
    private call: Call,
    readonly root: string,
    readonly branch: string,
  ) {}

  private git(args: string[], signal: AbortSignal) {
    return this.call("git", args, signal).then((stdout) => stdout.trim());
  }

  static async inspect(call: Call, signal: AbortSignal) {
    const root = (
      await call("git", ["rev-parse", "--show-toplevel"], signal)
    ).trimEnd();
    const branch = (
      await call("git", ["branch", "--show-current"], signal)
    ).trim();
    if (!branch) {
      throw new Error("Check out the PR branch first (HEAD is detached).");
    }
    return { root, branch };
  }

  async identity(signal: AbortSignal): Promise<CheckoutIdentity> {
    const [branch, head, rebasing] = await Promise.all([
      this.git(["branch", "--show-current"], signal),
      this.git(["rev-parse", "HEAD"], signal),
      this.rebasing(signal),
    ]);
    return { branch, head, rebasing };
  }

  private async rebasing(signal: AbortSignal): Promise<boolean> {
    for (const name of ["rebase-merge", "rebase-apply"]) {
      const path = await this.git(
        ["rev-parse", "--path-format=absolute", "--git-path", name],
        signal,
      );
      if (existsSync(path)) {
        return true;
      }
    }
    return false;
  }

  async remote(pr: Snapshot, signal: AbortSignal): Promise<string> {
    if (pr.headBranch !== this.branch || !pr.headRepo) {
      throw new Error(
        `This checkout must be on the PR head ${pr.headRepo}:${pr.headBranch}.`,
      );
    }
    await this.git(["check-ref-format", `refs/heads/${this.branch}`], signal);
    for (const remote of (await this.git(["remote"], signal))
      .split("\n")
      .filter(Boolean)) {
      const urls = (
        await this.git(
          ["remote", "get-url", "--push", "--all", "--", remote],
          signal,
        )
      ).split("\n");
      if (
        urls.length === 1 &&
        repoFromRemote(urls[0]) === pr.headRepo.toLowerCase()
      ) {
        return urls[0];
      }
    }
    throw new Error(
      `No unambiguous GitHub push URL in this checkout matches ${pr.headRepo}:${pr.headBranch}.`,
    );
  }

  async dirty(signal: AbortSignal): Promise<string[]> {
    const status = await this.call(
      "git",
      [
        "status",
        "--porcelain=v1",
        "-z",
        "--untracked-files=all",
        "--no-renames",
      ],
      signal,
    );
    return status
      .split("\0")
      .filter(Boolean)
      .map((entry) => entry.slice(3));
  }

  private async localCommit(oid: string, url: string, signal: AbortSignal) {
    if (!/^[0-9a-f]{40}$/.test(oid)) {
      throw new Error("Invalid Git revision.");
    }
    try {
      await this.git(["cat-file", "-e", `${oid}^{commit}`], signal);
    } catch (error) {
      if (!(error instanceof CommandError)) {
        throw error;
      }
      await this.git(
        [
          "fetch",
          "--no-tags",
          "--no-write-fetch-head",
          "--recurse-submodules=no",
          "--",
          url,
          oid,
        ],
        signal,
      );
    }
  }

  async assertAt(head: string, signal: AbortSignal) {
    const actual = await this.identity(signal);
    if (
      actual.branch !== this.branch ||
      actual.head !== head ||
      actual.rebasing
    ) {
      throw new Error(
        "The checkout branch, head, or rebase state changed outside Babysit.",
      );
    }
  }

  async sync(
    pr: Snapshot,
    remote: string,
    signal: AbortSignal,
    authorizePush: (range: string) => Promise<boolean>,
  ) {
    const { head, rebasing, branch } = await this.identity(signal);
    if (branch !== this.branch || rebasing) {
      throw new Error(
        "Finish the current Git operation before starting Babysit.",
      );
    }
    if (head === pr.head) {
      return { head, note: undefined };
    }
    await this.localCommit(pr.head, remote, signal);
    const ancestor = await this.git(["merge-base", head, pr.head], signal);
    if (ancestor === head) {
      await this.assertAt(head, signal);
      await this.git(
        [
          "-c",
          "merge.autostash=false",
          "merge",
          "--ff-only",
          "--no-overwrite-ignore",
          pr.head,
        ],
        signal,
      );
      await this.assertAt(pr.head, signal);
      return {
        head: pr.head,
        note: `Fast-forwarded the checkout to ${pr.head.slice(0, 7)}.`,
      };
    }
    if (ancestor !== pr.head) {
      throw new Error(
        "Local and PR histories diverged. Reconcile them before starting Babysit.",
      );
    }
    const range = await this.describe(pr.head, head, signal);
    if (!(await authorizePush(range))) {
      throw new Error(
        "Startup push not approved; the PR has auto-merge enabled.",
      );
    }
    await this.assertAt(head, signal);
    await this.push(pr, remote, head, false, signal);
    return { head, note: `Pushed existing local commits: ${range}` };
  }

  async describe(
    from: string,
    to: string,
    signal: AbortSignal,
  ): Promise<string> {
    return await this.git(
      ["log", "--format=%h %s", "--max-count=8", `${from}..${to}`],
      signal,
    );
  }

  async push(
    pr: Snapshot,
    remote: string,
    head: string,
    rewrite: boolean,
    signal: AbortSignal,
  ) {
    await this.assertAt(head, signal);
    if ((await this.remote(pr, signal)) !== remote) {
      throw new Error("The push URL changed outside Babysit.");
    }
    const ref = `refs/heads/${this.branch}`;
    await this.git(
      [
        "-c",
        "push.followTags=false",
        "push",
        "--no-follow-tags",
        "--recurse-submodules=no",
        ...(rewrite ? [`--force-with-lease=${ref}:${pr.head}`] : []),
        "--",
        remote,
        `${head}:${ref}`,
      ],
      signal,
    );
  }

  async commit(
    paths: string[],
    message: string,
    blockedPaths: Set<string>,
    signal: AbortSignal,
  ): Promise<string> {
    const allowed = new Set(await this.dirty(signal));
    const selected = [...new Set(paths)].map((path) => {
      const absolute = resolve(this.root, path);
      const relative = absolute.startsWith(`${this.root}${sep}`)
        ? absolute.slice(this.root.length + 1)
        : "";
      if (!allowed.has(relative) || blockedPaths.has(relative)) {
        throw new Error(`Not a Babysit change: ${path}`);
      }
      return relative;
    });
    // Path-limited commits exclude unrelated staged files. Add selected untracked
    // files explicitly because Git's path-limited commit only accepts tracked paths.
    await this.git(["--literal-pathspecs", "add", "--", ...selected], signal);
    await this.git(
      [
        "--literal-pathspecs",
        "commit",
        "--only",
        "-m",
        message,
        "--",
        ...selected,
      ],
      signal,
    );
    return this.git(["rev-parse", "HEAD"], signal);
  }

  async rebase(pr: Snapshot, signal: AbortSignal): Promise<string | undefined> {
    if ((await this.dirty(signal)).length) {
      throw new Error(
        "Uncommitted edits prevent a safe rebase. Keep or commit those changes before restarting Babysit.",
      );
    }
    await this.localCommit(
      pr.base,
      `https://github.com/${pr.target.owner}/${pr.target.repo}.git`,
      signal,
    );
    await this.protectIgnoredFiles(pr.base, signal);
    await this.runRebase(
      ["--no-autostash", "--no-update-refs", pr.base],
      signal,
    );
    return this.rebaseResult(signal);
  }

  private async protectIgnoredFiles(base: string, signal: AbortSignal) {
    // Rebase checks out the base, then replays commits. Git can overwrite an
    // ignored file at either step even when porcelain reports a clean tree.
    const git = (args: string[]) => this.call("git", args, signal);
    const [ignored, beforeReplay, replayed] = await Promise.all([
      git([
        "status",
        "--porcelain=v1",
        "-z",
        "--ignored=matching",
        "--untracked-files=normal",
      ]),
      git(["diff", "--name-only", "--no-renames", "-z", "HEAD", base]),
      git([
        "log",
        "--format=",
        "--name-only",
        "--no-renames",
        "--diff-filter=A",
        "-z",
        `${base}..HEAD`,
      ]),
    ]);
    const paths = `${beforeReplay}\0${replayed}`.split("\0").filter(Boolean);
    for (const entry of ignored
      .split("\0")
      .filter((item) => item.startsWith("!! "))) {
      const local = entry.slice(3).replace(/\/$/, "");
      if (
        paths.some(
          (path) =>
            path === local ||
            local.startsWith(`${path}/`) ||
            (path.startsWith(`${local}/`) &&
              (!entry.endsWith("/") ||
                obstructsCheckout(
                  join(this.root, local),
                  path.slice(local.length + 1),
                ))),
        )
      ) {
        throw new Error(
          `Rebase could overwrite ignored local work at ${local}. Left it untouched.`,
        );
      }
    }
  }

  async continueRebase(
    rebase: RebaseIdentity,
    paths: string[],
    signal: AbortSignal,
  ): Promise<string | undefined> {
    if (!(await this.ownsRebase(rebase, signal))) {
      throw new Error("The current rebase does not belong to Babysit.");
    }
    const unresolved = new Set(
      (
        await this.call(
          "git",
          ["diff", "--name-only", "--diff-filter=U", "-z"],
          signal,
        )
      )
        .split("\0")
        .filter(Boolean),
    );
    if (paths.some((path) => !unresolved.has(path))) {
      throw new Error(
        "Only currently conflicted paths may be staged by Babysit during a rebase.",
      );
    }
    if (paths.length) {
      await this.git(["--literal-pathspecs", "add", "--", ...paths], signal);
    }
    await this.runRebase(["--continue"], signal);
    return this.rebaseResult(signal);
  }

  private async runRebase(args: string[], signal: AbortSignal) {
    try {
      await this.git(
        [
          "-c",
          "core.editor=true",
          "-c",
          "rebase.updateRefs=false",
          "-c",
          "rebase.autoStash=false",
          "-c",
          "rebase.backend=merge",
          "rebase",
          ...args,
        ],
        signal,
      );
    } catch (error) {
      if (!(error instanceof CommandError) || !(await this.rebasing(signal))) {
        throw error;
      }
    }
  }

  private async rebaseResult(signal: AbortSignal) {
    return (await this.rebasing(signal))
      ? undefined
      : await this.git(["rev-parse", "HEAD"], signal);
  }

  async ownsRebase(
    rebase: RebaseIdentity,
    signal: AbortSignal,
  ): Promise<boolean> {
    const dir = await this.git(
      ["rev-parse", "--path-format=absolute", "--git-path", "rebase-merge"],
      signal,
    );
    const markers = {
      "head-name": `refs/heads/${this.branch}`,
      "orig-head": rebase.from,
      onto: rebase.onto,
    };
    try {
      return Object.entries(markers).every(
        ([file, expected]) =>
          readFileSync(join(dir, file), "utf8").trim() === expected,
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return false;
      }
      throw error;
    }
  }

  async abortRebase(rebase: RebaseIdentity, signal: AbortSignal) {
    if (await this.ownsRebase(rebase, signal)) {
      await this.git(["rebase", "--abort"], signal);
    } else if (await this.rebasing(signal)) {
      throw new Error(
        "The checkout contains a different rebase; left it untouched.",
      );
    }
  }
}
