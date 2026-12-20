import { afterEach, expect, it, vi } from "vitest";
import {
  BASE,
  HEAD,
  NEXT,
  githubReply,
  target,
  commentRow,
  threadRow,
} from "./github-fixture";
import { handleBabysit } from "./command";
import type { Exec } from "./github";
import { Babysit } from "./watch";
import type { Listen } from "./events";
import type { Disposition } from "./work";

const signal = new AbortController().signal;

function fixture(listen?: Listen) {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-01T00:00:00Z"));
  const response = githubReply();
  response.data.rateLimit.cost = 1;
  const pr = response.data.repository.pullRequest;
  const commit = pr.commits.nodes[0].commit;
  const check = commit.statusCheckRollup.contexts.nodes[0];
  check.isRequired = true;
  const state = {
    head: HEAD,
    idle: true,
    branch: "fix/reconnect",
    outage: false,
    rulesError: "",
    light: 0,
    full: 0,
    throttle: false,
    beforeRead: undefined as undefined | (() => Promise<void>),
  };
  const exec = vi.fn<Exec>(async (file, args) => {
    const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
    if (file === "gh") {
      if (state.throttle) {
        return {
          code: 1,
          stdout: "HTTP/2.0 429 Too Many Requests\nRetry-After: 75\n\n{}",
          stderr: "gh: secondary rate limit",
        };
      }
      if (state.outage) {
        throw new Error("GitHub unavailable");
      }
      if (args.includes("graphql")) {
        if (args.includes("detail=true")) {
          state.full++;
        } else {
          state.light++;
        }
        await state.beforeRead?.();
        return ok(JSON.stringify(response));
      }
      if (args.some((arg) => arg.includes("/rules/branches/"))) {
        return state.rulesError
          ? { code: 1, stdout: "", stderr: state.rulesError }
          : ok("[[]]");
      }
      if (args.some((arg) => arg.endsWith("/actions/runs"))) {
        return ok('[{"workflow_runs":[]}]');
      }
    } else if (file === "git") {
      if (args.includes("--show-toplevel")) {
        return ok("/fixture");
      }
      if (args.includes("--show-current")) {
        return ok(state.branch);
      }
      if (args.includes("get-url")) {
        return ok("https://github.com/acme/widgets.git");
      }
      if (args[0] === "remote") {
        return ok("origin");
      }
      if (args.includes("HEAD")) {
        return ok(state.head);
      }
    }
    throw new Error(`Unexpected fixture command: ${file} ${args.join(" ")}`);
  });
  const send = vi.fn<(message: string) => void>();
  const investigate = vi.fn((_message: string) => {
    state.idle = false;
  });
  const activity = { upsert: vi.fn(() => true), remove: vi.fn(() => true) };
  const watch = new Babysit({
    exec,
    listen,
    send,
    investigate,
    activity,
    idle: () => state.idle,
  });
  return {
    watch,
    send,
    investigate,
    activity,
    exec,
    state,
    pr,
    check,
    commit,
    response,
    start: () => watch.start("/fixture", target.url),
    settle: () => {
      state.idle = true;
      watch.settled();
    },
    item: (id: string) => watch.inspect(0).work.find((item) => item.id === id)!,
    report: (id: string, disposition: Disposition, summary = "Assessed") => {
      const ctx = watch.inspect(0);
      const item = ctx.work.find((work) => work.id === id)!;
      watch.report(ctx.watch, [
        { id, version: item.version, disposition, summary },
      ]);
    },
  };
}

afterEach(() => vi.useRealTimers());

it("coalesces stream events and uses fast model-free polls while waiting for review", async () => {
  let stream!: Parameters<Listen>[0];
  const f = fixture((options) => {
    stream = options;
    return new Promise<void>((resolve) =>
      options.signal.addEventListener("abort", () => resolve(), { once: true }),
    );
  });
  f.pr.reviewDecision = "REVIEW_REQUIRED";
  await f.start();
  stream.wake();
  stream.wake();
  await vi.advanceTimersByTimeAsync(501);
  expect(f.state.light).toBe(1);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(f.state.light).toBe(2);
  expect(f.state.full).toBe(1);
  expect(f.investigate).not.toHaveBeenCalled();
  expect(f.send).toHaveBeenCalledTimes(1);
  expect(f.send.mock.lastCall?.[0]).toContain(
    "### Babysit · [acme/widgets#42]",
  );
  await f.watch.stop(true);
  expect(stream.signal.aborted).toBe(true);
  expect(f.activity.remove).toHaveBeenCalledWith("pr");
});

it.each([
  [false, "Blocking (no required checks)"],
  [true, "Non-blocking (optional)"],
] as const)(
  "labels optional failures with required checks present: %s",
  async (required, impact) => {
    const f = fixture();
    f.check.isRequired = required;
    f.commit.statusCheckRollup.contexts.nodes.push({
      ...f.check,
      id: "lint",
      name: "lint",
      isRequired: false,
      conclusion: "FAILURE",
    });
    await f.start();
    expect(f.item("check:lint").title).toBe(`${impact}: lint`);
    await f.watch.stop(true);
  },
);

it("batches investigations and still works on new evidence while a user decision is pending", async () => {
  const f = fixture();
  const reply = commentRow("C3", "This is needed for the release");
  const thread = threadRow(
    commentRow("C1", "Keep selection on pagination", "robot", "Bot"),
    reply,
    commentRow("C4", "Thanks"),
  );
  f.pr.reviewThreads.nodes.push(thread);
  f.pr.comments.nodes.push(
    commentRow("C2", "Deployment succeeded", "preview", "Bot"),
  );
  f.check.conclusion = "FAILURE";
  await f.start();
  await vi.advanceTimersByTimeAsync(501);
  expect(f.investigate).toHaveBeenCalledTimes(1);
  expect(f.watch.inspect(0).work.map(({ id }) => id)).toEqual([
    "check:CHECK_1",
    "review:C2",
    "review:THREAD_1",
  ]);
  const id = f.watch.inspect(0).watch;
  expect(f.watch.discussion(id, "THREAD_1", 0).comments).toHaveLength(3);
  f.report("check:CHECK_1", "awaiting-external", "Rerun pending");
  f.report("review:C2", "assessed", "Deployment preview only");
  f.report(
    "review:THREAD_1",
    "awaiting-user",
    "Keep current pagination behaviour?",
  );
  const old = f.item("review:THREAD_1");
  f.settle();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(f.investigate).toHaveBeenCalledTimes(1);
  f.pr.comments.nodes.push(
    commentRow("C5", "On another topic: empty table on retry"),
  );
  f.state.idle = false;
  await vi.advanceTimersByTimeAsync(5_000);
  expect(f.investigate).toHaveBeenCalledTimes(1);
  expect(f.item("review:THREAD_1").disposition).toBe("awaiting-user");
  f.settle();
  await vi.advanceTimersByTimeAsync(501);
  expect(f.investigate).toHaveBeenCalledTimes(2);
  f.report("review:C5", "assessed");
  f.settle();
  reply.updatedAt = "2026-12-01T00:00:11Z";
  reply.body = "Clarification: selection across filters only";
  await vi.advanceTimersByTimeAsync(5_000);
  expect(f.investigate).toHaveBeenCalledTimes(3);
  expect(f.item("review:THREAD_1").disposition).toBeUndefined();
  expect(() =>
    f.watch.report(id, [
      { ...old, disposition: "assessed", summary: "Old approval" },
    ]),
  ).toThrow("Work changed");
});

it("does not treat a push or reply as resolution, and observes external resolve and reopen", async () => {
  const f = fixture();
  const thread = threadRow(
    commentRow("C1", "Problem checking the retry budget"),
  );
  f.pr.reviewThreads.nodes.push(thread);
  await f.start();
  await vi.advanceTimersByTimeAsync(501);
  f.report("review:THREAD_1", "awaiting-user", "Push, reply and resolve?");
  const id = f.watch.inspect(0).watch;
  f.state.head = f.pr.headRefOid = f.commit.oid = NEXT;
  thread.comments.nodes.push(
    commentRow("C2", "Fixed in the new revision", "author"),
  );
  await f.watch.reconcile(id, signal);
  expect(f.item("review:THREAD_1").disposition).toBeUndefined();
  f.report(
    "review:THREAD_1",
    "awaiting-external",
    "Reply posted; waiting for confirmation before resolving",
  );
  f.settle();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(f.investigate).toHaveBeenCalledTimes(1);
  expect(f.item("handoff")).toBeUndefined();
  thread.isResolved = true;
  await vi.advanceTimersByTimeAsync(5_000);
  expect(f.item("review:THREAD_1")).toBeUndefined();
  expect(f.item("handoff")).toBeDefined();
  thread.isResolved = false;
  await vi.advanceTimersByTimeAsync(5_000);
  expect(f.item("handoff")).toBeUndefined();
  expect(f.item("review:THREAD_1").disposition).toBeUndefined();
});

it("retains a failed re-review request after its source thread is resolved", async () => {
  const f = fixture();
  const thread = threadRow(commentRow("C1", "Please fix the retry timeout"));
  f.pr.reviewThreads.nodes.push(thread);
  await f.start();
  const id = f.watch.inspect(0).watch;
  f.state.idle = false;
  thread.isResolved = true;
  await f.watch.reconcile(id, signal);
  expect(f.item("review:THREAD_1")).toBeUndefined();
  f.watch.report(id, [], {
    followUp: {
      disposition: "blocked",
      summary:
        "Review request failed; confirm permissions and retry Alice's request.",
    },
  });
  expect(f.item("handoff")).toBeUndefined();
  const item = f.watch
    .inspect(0)
    .work.find((entry) => entry.kind === "follow-up")!;
  f.watch.status();
  expect(f.send.mock.lastCall?.[0]).toContain("Review request failed");
  f.report(item.id, "assessed");
  expect(f.item(item.id)).toBeUndefined();
  expect(f.item("handoff")).toBeDefined();
});

it("rejects an in-flight assessment after an intentional revision change without repeating settled triage", async () => {
  const f = fixture();
  f.pr.comments.nodes.push(
    commentRow("new", "Proposed change to the retry timeout"),
    commentRow("old", "Preview deployment ready"),
  );
  await f.start();
  f.report("review:old", "assessed");
  const assessment = f.item("review:new");
  const id = f.watch.inspect(0).watch;
  f.state.head = f.pr.headRefOid = f.commit.oid = NEXT;
  await f.watch.reconcile(id, signal);
  expect(f.item("review:old").disposition).toBe("assessed");
  expect(() =>
    f.watch.report(id, [
      {
        ...assessment,
        disposition: "awaiting-user",
        summary: "Publish fix on earlier head?",
      },
    ]),
  ).toThrow("Work changed");
  expect(f.item("review:new").disposition).toBeUndefined();
});

it("cancels an active user-initiated stewardship turn on stop, not an unrelated turn", async () => {
  const f = fixture();
  f.pr.reviewDecision = "REVIEW_REQUIRED";
  const abort = vi.fn();
  const ctx = {
    mode: "tui" as const,
    cwd: "/fixture",
    isIdle: () => false,
    abort,
  };
  f.check.conclusion = "FAILURE";
  await f.start();
  await vi.advanceTimersByTimeAsync(501);
  expect(f.investigate).toHaveBeenCalledOnce();
  f.watch.inspect(0);
  f.watch.userMessage(); // Follow-up delivered before the run settles.
  await handleBabysit("stop", ctx, f.watch, f.send);
  expect(abort).not.toHaveBeenCalled();
  await f.start();
  f.watch.userMessage();
  f.watch.inspect(0);
  await handleBabysit("stop", ctx, f.watch, f.send);
  expect(abort).toHaveBeenCalledOnce();
  expect(f.watch.active).toBe(false);
});

it("retains interrupted work, then surfaces a blocker instead of retrying forever", async () => {
  const f = fixture();
  f.check.conclusion = "FAILURE";
  await f.start();
  await vi.advanceTimersByTimeAsync(501);
  f.settle();
  await vi.advanceTimersByTimeAsync(501);
  expect(f.investigate).toHaveBeenCalledTimes(2);
  f.settle();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(f.investigate).toHaveBeenCalledTimes(2);
  expect(f.item("check:CHECK_1").disposition).toBe("blocked");
  f.watch.status();
  expect(f.send.mock.lastCall?.[0]).toContain("ended twice without an outcome");
});

it("attaches with unpublished work without mutating it, reconciles a manual push, then ends on branch switch", async () => {
  const f = fixture();
  f.state.head = NEXT;
  f.pr.reviewDecision = "REVIEW_REQUIRED";
  await f.start();
  expect(f.item("checkout")).toBeDefined();
  expect(f.exec.mock.calls.flatMap(([, args]) => args)).not.toEqual(
    expect.arrayContaining(["push"]),
  );
  const id = f.watch.inspect(0).watch;
  f.pr.headRefOid = f.commit.oid = NEXT;
  await f.watch.reconcile(id, signal);
  expect(f.item("checkout")).toBeUndefined();
  f.state.branch = "unrelated";
  await vi.advanceTimersByTimeAsync(501);
  expect(f.watch.active).toBe(false);
  expect(f.send.mock.lastCall?.[0]).toContain("Checkout branch changed");
});

it("backs off on rate limiting despite event wake-ups and resumes without a stale handoff", async () => {
  let stream!: Parameters<Listen>[0];
  const f = fixture((options) => {
    stream = options;
    return Promise.resolve();
  });
  await f.start();
  f.state.throttle = true;
  await vi.advanceTimersByTimeAsync(501);
  expect(f.investigate).not.toHaveBeenCalled();
  const calls = f.exec.mock.calls.length;
  stream.wake();
  await vi.advanceTimersByTimeAsync(74_000);
  expect(f.exec.mock.calls).toHaveLength(calls);
  expect(f.investigate).not.toHaveBeenCalled();
  f.state.throttle = false;
  await vi.advanceTimersByTimeAsync(1_000);
  expect(f.investigate).toHaveBeenCalledTimes(1);
});

it("uses reported query cost to slow observation on a shared quota", async () => {
  const f = fixture();
  f.pr.reviewDecision = "REVIEW_REQUIRED";
  f.response.data.rateLimit.cost = 2;
  f.response.data.rateLimit.remaining = 200;
  await f.start();
  await vi.advanceTimersByTimeAsync(40_000);
  expect(f.state.light).toBe(1);
});

it("uses fallback CI through merge validation on a Free private repository", async () => {
  const f = fixture();
  f.check.isRequired = false;
  f.state.rulesError =
    "gh: Upgrade to GitHub Pro or make this repository public to enable this feature. (HTTP 403)\n";
  await f.start();
  await vi.advanceTimersByTimeAsync(61_000);
  const id = f.watch.inspect(0).watch;
  await f.watch.handoff(id, f.item("handoff").version, signal);
  await expect(f.watch.validate(HEAD, signal)).resolves.toMatchObject({
    head: HEAD,
  });
  f.state.rulesError = "gh: Resource not accessible by integration (HTTP 403)";
  await expect(f.watch.validate(HEAD, signal)).rejects.toThrow(
    "Resource not accessible",
  );
});

it("revalidates fresh evidence on handoff and refuses to validate a stale merge decision", async () => {
  const f = fixture();
  await f.start();
  await vi.advanceTimersByTimeAsync(501);
  const id = f.watch.inspect(0).watch;
  let item = f.item("handoff");
  f.check.conclusion = "FAILURE";
  await expect(f.watch.handoff(id, item.version, signal)).rejects.toThrow(
    "Evidence changed",
  );
  expect(f.watch.active).toBe(true);
  f.check.conclusion = "SUCCESS";
  await f.watch.reconcile(id, signal);
  item = f.item("handoff");
  await expect(
    f.watch.handoff(id, item.version, signal),
  ).resolves.toMatchObject({ head: HEAD, mergeMethod: "squash" });
  expect(f.activity.remove).toHaveBeenCalledWith("pr");
  expect(f.watch.active).toBe(false);
  await expect(f.watch.validate(HEAD, signal)).resolves.toMatchObject({
    head: HEAD,
  });
  f.pr.baseRefOid = BASE.replace(/^a/, "1");
  await expect(f.watch.validate(HEAD, signal)).rejects.toThrow(
    "handoff is stale",
  );
});

it("keeps watching during the enqueue decision and after the requested enqueue", async () => {
  const f = fixture();
  f.pr.isMergeQueueEnabled = true;
  await f.start();
  await vi.advanceTimersByTimeAsync(501);
  const id = f.watch.inspect(0).watch;
  await expect(
    f.watch.handoff(id, f.item("handoff").version, signal),
  ).resolves.toMatchObject({ watching: true, queue: "required" });
  f.settle();
  expect(f.item("handoff").disposition).toBe("awaiting-user");
  expect(f.watch.active).toBe(true);
  await expect(f.watch.validate(HEAD, signal)).resolves.toMatchObject({
    head: HEAD,
    queue: "required",
  });
  f.pr.isInMergeQueue = true;
  await f.watch.reconcile(id, signal);
  expect(f.watch.handedOff).toBe(false);
  expect(f.watch.active).toBe(true);
  f.pr.state = "MERGED";
  await vi.advanceTimersByTimeAsync(5_000);
  expect(f.watch.active).toBe(false);
  expect(f.send.mock.lastCall?.[0]).toContain("Merged [acme/widgets#42]");
});

it("waits for a stable set of fallback checks", async () => {
  const f = fixture();
  f.check.isRequired = false;
  f.check.status = "IN_PROGRESS";
  await f.start();
  await vi.advanceTimersByTimeAsync(10_000);
  f.check.status = "COMPLETED";
  await vi.advanceTimersByTimeAsync(59_000);
  expect(f.item("handoff")).toBeUndefined();
  await vi.advanceTimersByTimeAsync(6_000);
  expect(f.item("handoff")).toBeDefined();
});

it("does not deliver work or a handoff from a refresh completing after stop", async () => {
  const f = fixture();
  await f.start();
  await vi.advanceTimersByTimeAsync(501);
  const { watch } = f.watch.inspect(0);
  let started!: () => void;
  let finishRead!: () => void;
  const entered = new Promise<void>((resolve) => {
    started = resolve;
  });
  const release = new Promise<void>((resolve) => {
    finishRead = resolve;
  });
  f.state.beforeRead = () => {
    started();
    return release;
  };
  const result = expect(
    f.watch.handoff(watch, f.item("handoff").version, signal),
  ).rejects.toThrow("no longer active");
  await entered;
  await f.watch.stop(true);
  finishRead();
  await result;
  expect(f.watch.handedOff).toBe(false);
  expect(f.investigate).toHaveBeenCalledTimes(1);
});

it.each(["auto-merge", "queue"])(
  "monitors %s until a terminal outcome without offering another merge",
  async (mode) => {
    const f = fixture();
    if (mode === "auto-merge") {
      f.pr.autoMergeRequest = { enabledAt: "2026-12-01" };
    } else {
      f.pr.isInMergeQueue = true;
    }
    await f.start();
    await vi.advanceTimersByTimeAsync(5_501);
    expect(f.item("handoff")).toBeUndefined();
    expect(f.investigate).not.toHaveBeenCalled();
    f.pr.state = "MERGED";
    await vi.advanceTimersByTimeAsync(5_000);
    expect(f.send.mock.lastCall?.[0]).toContain("Merged [acme/widgets#42]");
    expect(f.activity.remove).toHaveBeenCalledWith("pr");
  },
);
