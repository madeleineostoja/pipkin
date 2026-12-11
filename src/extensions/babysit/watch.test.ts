import { afterEach, describe, expect, it, vi } from "vitest";
import { githubReply, HEAD, target } from "./github-fixture";
import type { Exec } from "./github";
import { Babysit } from "./watch";
import type { Listen } from "./events";

const FIX = "d".repeat(40);

function fixture(listen?: Listen) {
  vi.useFakeTimers();
  const response = githubReply();
  const pr = response.data.repository.pullRequest;
  const check = pr.commits.nodes[0].commit.statusCheckRollup.contexts.nodes[0];
  const state = {
    head: HEAD,
    idle: true,
    branch: "fix/reconnect",
    outage: false,
    fix: false,
    reads: 0,
    beforeRead: undefined as (() => Promise<void>) | undefined,
  };
  const published: string[][] = [];
  const exec: Exec = async (file, args) => {
    const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
    if (file === "gh") {
      if (state.outage) {
        throw new Error("GitHub unavailable");
      }
      if (args.includes("graphql")) {
        state.reads++;
        await state.beforeRead?.();
        return ok(JSON.stringify(response));
      }
      if (args.some((arg) => arg.includes("/rules/branches/"))) {
        return ok("[[]]");
      }
      if (args.some((arg) => arg.endsWith("/actions/runs"))) {
        return ok(JSON.stringify([{ workflow_runs: [] }]));
      }
      if (args.some((arg) => arg.endsWith("/actions/workflows"))) {
        return ok(JSON.stringify([{ workflows: [] }]));
      }
      if (args.includes("PUT")) {
        published.push(args);
        return ok(JSON.stringify({ merged: true, message: "Merged" }));
      }
    } else {
      if (args.includes("--show-toplevel")) {
        return ok("/fixture");
      }
      if (args.includes("--show-current")) {
        return ok(state.branch);
      }
      if (args.includes("--git-path")) {
        return ok("/fixture/not-in-progress");
      }
      if (args.includes("get-url")) {
        return ok("https://github.com/acme/widgets.git");
      }
      if (args[0] === "remote") {
        return ok("origin");
      }
      if (args.includes("check-ref-format")) {
        return ok();
      }
      if (args.includes("HEAD")) {
        return ok(state.head);
      }
      if (args.includes("status")) {
        return ok(` M reconnect.ts\0${state.fix ? " M retry.ts\0" : ""}`);
      }
      if (args.includes("commit")) {
        state.head = FIX;
        return ok();
      }
      if (args.includes("add")) {
        return ok();
      }
      if (args.includes("log")) {
        return ok("ddddddd Fix retry deadline");
      }
      if (args.includes("push")) {
        published.push(args);
        return ok();
      }
    }
    throw new Error(`Unexpected fixture command: ${file} ${args.join(" ")}`);
  };
  const send = vi.fn<(message: string) => void>();
  const investigate = vi.fn<(message: string) => void>();
  const activity = { upsert: vi.fn(() => true), remove: vi.fn(() => true) };
  const watch = new Babysit({
    exec,
    listen,
    send,
    investigate,
    activity,
    idle: () => state.idle,
  });
  const start = () => watch.start("/fixture", target.url, async () => false);
  const token = () => /token (pr-\w+)/.exec(investigate.mock.lastCall![0])![1];
  const approval = () =>
    /\/babysit approve ([a-f\d]+)/.exec(send.mock.lastCall![0])![1];
  return {
    watch,
    approval,
    start,
    token,
    send,
    investigate,
    state,
    pr,
    check,
    activity,
    published,
  };
}

afterEach(() => vi.useRealTimers());

describe("Babysit watch", () => {
  it("coalesces event wake-ups, reconciles gaps while connected, and falls back to polling after exit", async () => {
    let callbacks!: Parameters<Listen>[0];
    let exit!: () => void;
    const f = fixture((options) => {
      callbacks = options;
      return new Promise<void>((resolve) => {
        exit = resolve;
        options.signal.addEventListener("abort", resolve as () => void, {
          once: true,
        });
      });
    });
    f.pr.reviewDecision = "REVIEW_REQUIRED";
    await f.start();
    callbacks.connected(true);
    callbacks.wake();
    callbacks.wake();
    expect(f.state.reads).toBe(1);
    await vi.advanceTimersByTimeAsync(500);
    expect(f.state.reads).toBe(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(f.state.reads).toBe(3);
    exit();
    await Promise.resolve();
    await Promise.resolve();
    f.watch.status();
    expect(f.send.mock.lastCall?.[0]).toContain("GitHub polling");
    f.check.conclusion = "FAILURE";
    await vi.advanceTimersByTimeAsync(30_000);
    expect(f.investigate).toHaveBeenCalledTimes(1);
    await f.watch.stop(true);
    expect(callbacks.signal.aborted).toBe(true);
  });

  it("turns an existing failure into one queued investigation, not repeated notifications", async () => {
    const f = fixture();
    f.state.idle = false;
    f.check.conclusion = "FAILURE";
    await f.start();
    expect(f.send.mock.lastCall?.[0]).toContain("Fix reconnect after sleep");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(f.investigate).not.toHaveBeenCalled();
    f.state.idle = true;
    f.watch.settled();
    expect(f.investigate).toHaveBeenCalledTimes(1);
    const work = await f.watch.act(f.token(), { kind: "begin" });
    expect(work).toContain("linux-tests");
    await f.watch.act(f.token(), {
      kind: "report",
      summary: "Reproduced the timeout; needs a fix",
      handled: [],
    });
    f.watch.settled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(f.investigate).toHaveBeenCalledTimes(1);
    expect(f.send).not.toHaveBeenCalledWith(
      expect.stringContaining("Ready to merge"),
    );
    await f.watch.stop(true);
    expect(f.activity.remove).toHaveBeenCalledWith("pr");
    await expect(f.watch.act(f.token(), { kind: "begin" })).rejects.toThrow(
      "no longer current",
    );
  });

  it("preserves pre-existing edits, asks before publishing a fix, and rejects approval after remote movement", async () => {
    const f = fixture();
    f.check.conclusion = "FAILURE";
    await f.start();
    const task = f.token();
    await f.watch.act(task, { kind: "begin" });
    await expect(
      f.watch.act(task, {
        kind: "commit",
        paths: ["reconnect.ts"],
        message: "Must not publish unrelated work",
      }),
    ).rejects.toThrow("Not a Babysit change");
    f.state.fix = true;
    await f.watch.act(task, {
      kind: "commit",
      paths: ["retry.ts"],
      message: "Fix retry deadline",
    });
    await f.watch.act(task, {
      kind: "propose-push",
      addressed: [],
      verification: "Focused retry tests pass",
    });
    expect(f.send.mock.lastCall?.[0]).toContain("Push the prepared commits");
    expect(f.published).toHaveLength(0);
    f.pr.headRefOid = FIX;
    f.pr.commits.nodes[0].commit.oid = FIX;
    await f.watch.approve("/fixture", f.approval());
    expect(f.send.mock.lastCall?.[0]).toContain(
      "expected bbbbbbb, but GitHub reports ddddddd",
    );
    expect(f.published).toHaveLength(0);
  });

  it("waits through an API error and offers a head-bound merge once a fresh snapshot is ready", async () => {
    const f = fixture();
    f.check.isRequired = true;
    await f.start();
    f.state.outage = true;
    await vi.advanceTimersByTimeAsync(1);
    expect(f.send).not.toHaveBeenCalledWith(
      expect.stringContaining("Ready to merge"),
    );
    f.state.outage = false;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(f.send.mock.lastCall?.[0]).toContain(
      "Ready to merge · PR #42 at bbbbbbb",
    );
    expect(f.activity.remove).toHaveBeenCalledWith("pr");
    expect(f.published).toHaveLength(0);
    f.pr.headRefOid = FIX;
    f.pr.commits.nodes[0].commit.oid = FIX;
    await expect(f.watch.approve("/fixture", f.approval())).rejects.toThrow(
      "merge offer is stale",
    );
    expect(f.published).toHaveLength(0);
  });

  it("waits for a stable fallback check set instead of using the first passing result", async () => {
    const f = fixture();
    f.check.status = "IN_PROGRESS";
    await f.start();
    f.check.status = "COMPLETED";
    await vi.advanceTimersByTimeAsync(60_000);
    expect(f.send).not.toHaveBeenCalledWith(
      expect.stringContaining("Ready to merge"),
    );
    await vi.advanceTimersByTimeAsync(30_000);
    expect(f.send.mock.lastCall?.[0]).toContain("Ready to merge");
  });

  it("cancels an already approved handoff before the merge is dispatched", async () => {
    const f = fixture();
    f.check.isRequired = true;
    await f.start();
    await vi.advanceTimersByTimeAsync(1);
    let release!: () => void;
    let reading!: () => void;
    const entered = new Promise<void>((resolve) => {
      reading = resolve;
    });
    f.state.beforeRead = () =>
      new Promise<void>((resolve) => {
        release = resolve;
        reading();
      });
    const approved = f.watch.approve("/fixture", f.approval());
    const result = expect(approved).rejects.toMatchObject({
      name: "AbortError",
    });
    await entered;
    const stop = f.watch.stop(true);
    release();
    await Promise.all([result, stop]);
    expect(f.published).toHaveLength(0);
    expect(f.send.mock.lastCall?.[0]).toContain("Nothing was submitted");
  });

  it("reports a merge that happens during the watch and clears Activity immediately", async () => {
    const f = fixture();
    f.pr.reviewDecision = "REVIEW_REQUIRED";
    await f.start();
    f.pr.state = "MERGED";
    await vi.advanceTimersByTimeAsync(30_000);
    expect(f.send.mock.lastCall?.[0]).toContain(
      "Merged: PR #42. Watching stopped.",
    );
    expect(f.activity.remove).toHaveBeenCalledWith("pr");
  });
});
