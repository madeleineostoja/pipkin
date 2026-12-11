import { execFile } from "node:child_process";
import {
  mkdirSync,
  readFileSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, expect, it } from "vitest";
import { Checkout } from "./checkout";
import { command } from "./github";
import { target } from "./github-fixture";
import type { Snapshot } from "./state";

const roots: string[] = [];
const signal = new AbortController().signal;
const run = promisify(execFile);
afterEach(() =>
  roots
    .splice(0)
    .forEach((root) => rmSync(root, { recursive: true, force: true })),
);

async function fixture() {
  const root = mkdtempSync(join(tmpdir(), "pipkin-babysit-"));
  roots.push(root);
  const bare = join(root, "remote");
  const checkout = join(root, "checkout");
  const ghURL = "https://github.com/acme/widgets.git";
  const makeCall = (cwd: string) =>
    command(async (file, args, options) => {
      try {
        const input = args.map((arg) =>
          arg === ghURL && !args.includes("add") ? bare : arg,
        );
        const result = await run(file, input, {
          cwd,
          signal: options.signal,
          timeout: options.timeout,
        });
        return { ...result, code: 0 };
      } catch (error) {
        const e = error as { code: number; stderr: string; stdout: string };
        return { code: e.code, stdout: e.stdout, stderr: e.stderr };
      }
    }, cwd);
  await makeCall(root)("git", ["init", "--bare", bare], signal);
  await makeCall(root)("git", ["init", "-b", "main", checkout], signal);
  const git = async (...args: string[]) =>
    (await makeCall(checkout)("git", args, signal)).trim();
  await git("config", "user.name", "Pipkin Fixture");
  await git("config", "user.email", "pipkin@example.invalid");
  await git("remote", "add", "origin", ghURL);
  const file = (name: string, value: string) =>
    writeFileSync(join(checkout, name), value);
  const commit = async (message: string, name: string, value: string) => {
    file(name, value);
    await git("add", name);
    await git("commit", "-m", message);
    return git("rev-parse", "HEAD");
  };
  const base = await commit("Initial", "shared", "base\n");
  await git("switch", "-c", "fix/reconnect");
  const owner = new Checkout(makeCall(checkout), checkout, "fix/reconnect");
  const pr = {
    target,
    headBranch: "fix/reconnect",
    headRepo: "acme/widgets",
    head: base,
    base,
  } as Snapshot;
  const remote = () => owner.remote(pr, signal);
  return { owner, pr, git, file, commit, remote, bare, raw: makeCall(bare) };
}

it("fast-forwards without ingesting local edits and only commits the selected file", async () => {
  const f = await fixture();
  const head = await f.commit("Remote", "remote-change", "change\n");
  await f.git("reset", "--hard", f.pr.head);
  f.file("shared", "unrelated and staged\n");
  await f.git("add", "shared");
  const synced = await f.owner.sync(
    { ...f.pr, head },
    await f.remote(),
    signal,
    async () => false,
  );
  expect(synced.head).toBe(head);
  expect(await f.owner.dirty(signal)).toEqual(["shared"]);
  f.file("fix", "local fix\n");
  const fixed = await f.owner.commit(
    ["fix"],
    "Prepare fix",
    new Set(["shared"]),
    signal,
  );
  expect(await f.git("show", "--format=", "--name-only", fixed)).toBe("fix");
  expect(await f.git("diff", "--cached", "--name-only")).toBe("shared");
});

it("does not fast-forward over an ignored local file", async () => {
  const f = await fixture();
  const incoming = await f.commit(
    "Track generated config",
    "local-config",
    "tracked\n",
  );
  await f.git("reset", "--hard", f.pr.head);
  f.file(".git/info/exclude", "local-config\n");
  f.file("local-config", "local value\n");
  await expect(
    f.owner.sync(
      { ...f.pr, head: incoming },
      await f.remote(),
      signal,
      async () => false,
    ),
  ).rejects.toThrow(/would be overwritten/);
  expect((await f.owner.identity(signal)).head).toBe(f.pr.head);
  expect(readFileSync(join(f.owner.root, "local-config"), "utf8")).toBe(
    "local value\n",
  );
});

it("does not rebase over a file inside an ignored local directory", async () => {
  const f = await fixture();
  await f.git("switch", "main");
  mkdirSync(join(f.owner.root, "cache/a"), { recursive: true });
  const base = await f.commit("Track nested file", "cache/a/b", "tracked\n");
  await f.git("switch", "fix/reconnect");
  const head = await f.commit("Feature", "feature", "local feature\n");
  mkdirSync(join(f.owner.root, "cache"), { recursive: true });
  f.file(".git/info/exclude", "cache/\n");
  f.file("cache/a", "local value\n");
  await expect(f.owner.rebase({ ...f.pr, head, base }, signal)).rejects.toThrow(
    "could overwrite ignored local work",
  );
  expect((await f.owner.identity(signal)).head).toBe(head);
  expect(readFileSync(join(f.owner.root, "cache/a"), "utf8")).toBe(
    "local value\n",
  );
});

it("pushes only existing startup commits and rejects rebase publication over a new remote head", async () => {
  const f = await fixture();
  const url = await f.remote();
  await f.owner.push(f.pr, url, f.pr.head, false, signal);
  const pushed = await f.commit("Feature", "shared", "feature\n");
  f.file("unpublished", "local only\n");
  await f.owner.sync(f.pr, url, signal, async () => true);
  expect(
    (
      await f.raw("git", ["rev-parse", "refs/heads/fix/reconnect"], signal)
    ).trim(),
  ).toBe(pushed);
  expect(await f.owner.dirty(signal)).toEqual(["unpublished"]);
  await f.git("clean", "-f", "unpublished");
  await f.git("switch", "main");
  const base = await f.commit("Base update", "shared", "main\n");
  await f.git("switch", "fix/reconnect");
  const updated = { ...f.pr, head: pushed, base };
  expect(await f.owner.rebase(updated, signal)).toBeUndefined();
  expect((await f.owner.identity(signal)).rebasing).toBe(true);
  const rebase = { from: pushed, onto: base };
  await expect(
    f.owner.abortRebase({ ...rebase, onto: f.pr.base }, signal),
  ).rejects.toThrow("different rebase");
  expect((await f.owner.identity(signal)).rebasing).toBe(true);
  await f.owner.abortRebase(rebase, signal);
  expect((await f.owner.identity(signal)).head).toBe(pushed);
  expect(await f.owner.rebase(updated, signal)).toBeUndefined();
  f.file("shared", "integrated\n");
  const rebased = (await f.owner.continueRebase(rebase, ["shared"], signal))!;
  expect(await f.git("rev-parse", "HEAD^")).toBe(base);
  await f.raw(
    "git",
    ["update-ref", "refs/heads/fix/reconnect", f.pr.head],
    signal,
  );
  await expect(
    f.owner.push(updated, url, rebased, true, signal),
  ).rejects.toThrow("stale info");
  expect(
    (
      await f.raw("git", ["rev-parse", "refs/heads/fix/reconnect"], signal)
    ).trim(),
  ).toBe(f.pr.head);
});
