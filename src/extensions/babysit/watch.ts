import type { ActivityPublisher } from "#ui/activity";
import { randomUUID } from "node:crypto";
import { locate, verifyCheckout, type Location } from "./checkout";
import type { Listen } from "./events";
import { command, CommandError, GitHub, type Call, type Exec } from "./github";
import { link, literal, statusMarkdown } from "./presentation";
import {
  checkGates,
  ciEvidence,
  compact,
  fingerprint,
  parseTarget,
  readiness,
  type Snapshot,
} from "./state";
import {
  outstanding,
  Work,
  type FollowUp,
  type Report,
  type WorkItem,
} from "./work";

const POLL = 5_000;
const FULL_POLL = 60_000;
const CI_GRACE = 60_000;
const EVENT_DELAY = 500;
const ACTIVITY_ID = "pr";
const ROUND_SIZE = 16;

type Round = Pick<WorkItem, "id" | "version">[];
type Watch = {
  id: string;
  stop: AbortController;
  gh: GitHub;
  git: Call;
  pr: Snapshot;
  location: Location;
  signature: string;
  fullAt: number;
  ciSince: number;
  since: number;
  work: Work;
  round?: Round;
  progress?: string;
  completed: string[];
  authority?: string;
  timer?: ReturnType<typeof setTimeout>;
  due?: number;
  read?: Promise<void>;
  wakeAgain: boolean;
  listener?: Promise<void>;
  failures: number;
  error?: string;
  retryAt: number;
  pollCost: number;
};
type Handoff = {
  id: string;
  pr: Snapshot;
  evidence: string;
  gh: GitHub;
  stop: AbortController;
};

type Host = {
  exec: Exec;
  listen?: Listen;
  activity: Pick<ActivityPublisher, "upsert" | "remove">;
  send(text: string): void;
  investigate(text: string): void;
  idle(): boolean;
};

function explain(error: unknown) {
  return error instanceof Error
    ? compact(error.message, 280)
    : "Unexpected error";
}

function seal(pr: Snapshot, signature: string) {
  return fingerprint([
    signature,
    pr.requiredChecks,
    pr.approvalRequired,
    pr.workflows,
  ]);
}

export class Babysit {
  #watch?: Watch;
  #starting?: AbortController;
  #handoff?: Handoff;
  #turnWatch?: string;

  constructor(private readonly host: Host) {}

  get active() {
    return Boolean(this.#watch);
  }
  get investigating() {
    return (
      this.#watch?.round !== undefined ||
      (this.#turnWatch !== undefined &&
        (this.#turnWatch === this.#watch?.id ||
          this.#turnWatch === this.#handoff?.id))
    );
  }
  get handedOff() {
    return Boolean(this.#handoff);
  }

  async start(cwd: string, url: string) {
    if (this.#watch || this.#starting) {
      throw new Error(
        "Already tending a PR. Use /babysit status or /babysit stop.",
      );
    }
    const cancel = new AbortController();
    this.#starting = cancel;
    try {
      const { signal } = cancel;
      const root = (
        await command(this.host.exec, cwd)(
          "git",
          ["rev-parse", "--show-toplevel"],
          signal,
        )
      ).trimEnd();
      const git = command(this.host.exec, root);
      const gh = new GitHub(git);
      const location = await locate(git, signal);
      if (!location.branch) {
        throw new Error("Check out the PR branch before starting Babysit.");
      }
      const target = url ? parseTarget(url) : await gh.discover(signal);
      const { pr, signature } = await gh.snapshot(target, signal);
      if (pr.state !== "OPEN") {
        throw new Error(
          `PR #${target.number} is ${pr.state.toLowerCase()}, not open.`,
        );
      }
      await verifyCheckout(git, location, pr, signal);
      if (!url) {
        await gh.verifyUnique(pr, signal);
      }
      signal.throwIfAborted();
      this.#handoff?.stop.abort();
      this.#handoff = undefined;
      const now = Date.now();
      const w: Watch = {
        id: randomUUID(),
        stop: cancel,
        gh,
        git,
        pr,
        signature,
        location,
        fullAt: now,
        ciSince: now,
        since: now,
        work: new Work(),
        completed: [],
        wakeAgain: false,
        failures: 0,
        retryAt: 0,
        pollCost: Math.max(1, gh.cost),
      };
      this.#watch = w;
      this.update(w);
      this.status();
      this.schedule(w, EVENT_DELAY);
      w.listener = this.host
        .listen?.({
          cwd: root,
          target: pr.target,
          signal,
          wake: () => {
            if (w.read) {
              w.wakeAgain = true;
            } else {
              this.schedule(w, EVENT_DELAY);
            }
          },
        })
        .catch(() => undefined);
    } finally {
      if (this.#starting === cancel) {
        this.#starting = undefined;
      }
    }
  }

  status() {
    const w = this.#watch;
    if (w) {
      this.host.send(
        statusMarkdown(
          w.pr,
          this.next(w),
          w.work.items,
          w.completed,
          w.location.head,
          w.error,
        ),
      );
    } else if (this.#handoff) {
      const { pr } = this.#handoff;
      this.host.send(
        `**Babysit:** Handed off ${link(pr)} at \`${pr.head.slice(0, 7)}\`. Watching stopped. Merge eligibility must be checked again before merging.`,
      );
    } else {
      this.host.send(
        this.#starting
          ? "**Babysit:** Checking the PR and checkout."
          : "**Babysit:** No active watch.",
      );
    }
  }

  async stop(announce: boolean) {
    const starting = this.#starting;
    starting?.abort();
    const handoff = this.#handoff;
    handoff?.stop.abort();
    this.#handoff = undefined;
    this.#turnWatch = undefined;
    const w = this.#watch;
    if (w) {
      this.detach(w);
    }
    await w?.listener;
    if (announce) {
      this.host.send(
        w
          ? `**Babysit:** Stopped watching ${link(w.pr)}. Local work was left in place.`
          : starting
            ? "**Babysit:** Startup cancelled."
            : handoff
              ? "**Babysit:** Merge handoff cleared."
              : "**Babysit:** No active watch.",
      );
    }
  }

  private detach(w: Watch) {
    if (this.#watch !== w) {
      return;
    }
    this.#watch = undefined;
    if (this.#handoff?.id === w.id && this.#handoff.pr.queue === "required") {
      this.#handoff.stop.abort();
      this.#handoff = undefined;
    }
    w.stop.abort();
    clearTimeout(w.timer);
    this.host.activity.remove(ACTIVITY_ID);
  }

  private end(w: Watch, message: string) {
    this.detach(w);
    this.host.send(`**Babysit:** ${message} ${link(w.pr)}. Watching stopped.`);
  }

  private ciSettled(w: Watch) {
    return checkGates(w.pr).enforced || Date.now() - w.ciSince >= CI_GRACE;
  }

  private blocker(w: Watch) {
    if (w.error) {
      return "Retrying GitHub or checkout observation";
    }
    if (!w.location.branch) {
      return "Waiting for the checkout to return to the PR branch";
    }
    if (w.location.head !== w.pr.head) {
      return "Local revision differs from the published revision";
    }
    return readiness(w.pr, this.ciSettled(w));
  }

  private update(w: Watch) {
    const revision = fingerprint([
      w.location,
      w.pr.head,
      w.pr.base,
      w.pr.autoMerge,
    ]);
    w.work.update(
      outstanding(w.pr, w.location, Date.now() - w.ciSince >= CI_GRACE),
      revision,
    );
    const eligible =
      !this.blocker(w) &&
      !w.pr.autoMerge &&
      w.work.items.every(
        (item) => item.kind === "handoff" || item.disposition === "assessed",
      );
    const candidate = eligible ? seal(w.pr, w.signature) : undefined;
    if (this.#handoff?.id === w.id && candidate !== this.#handoff.evidence) {
      this.#handoff.stop.abort();
      this.#handoff = undefined;
    }
    w.work.offerHandoff(candidate);
    this.activity(w);
  }

  private next(w: Watch) {
    if (w.error) {
      return "Retrying GitHub or checkout observation";
    }
    if (w.progress) {
      return w.progress;
    }
    if (w.pr.queue === "queued") {
      return "Waiting in the merge queue";
    }
    if (w.round) {
      return "Assessing PR evidence";
    }
    const pending = w.work.pending.length;
    if (pending) {
      return pending === 1
        ? w.work.pending[0].title
        : `Assess ${pending} items together`;
    }
    if (w.work.items.some((item) => item.disposition === "awaiting-user")) {
      return "Waiting for your input";
    }
    if (w.work.items.some((item) => item.disposition === "blocked")) {
      return "Blocked — see /babysit status";
    }
    return (
      this.blocker(w) ??
      (w.pr.autoMerge
        ? "Waiting for GitHub auto-merge"
        : "Waiting for reviewer or GitHub activity")
    );
  }

  private activity(w: Watch) {
    const action = w.work.items.find(
      (item) =>
        item.disposition === "awaiting-user" || item.disposition === "blocked",
    );
    const detail = w.error ?? action?.summary ?? w.completed.at(-1);
    this.host.activity.upsert({
      id: ACTIVITY_ID,
      label: `PR #${w.pr.target.number}`,
      title: compact(this.next(w), 200),
      state:
        !w.error && (w.round || w.progress)
          ? "running"
          : w.work.pending.length && !w.error && w.pr.queue !== "queued"
            ? "queued"
            : "waiting",
      detail: detail && compact(detail, 240),
      startedAt: w.since,
      updatedAt: Date.now(),
    });
  }

  private dispatch(w: Watch) {
    if (
      w.stop.signal.aborted ||
      w.error ||
      w.round ||
      w.pr.queue === "queued" ||
      !this.host.idle()
    ) {
      return;
    }
    const pending = w.work.pending;
    const batch = (
      w.location.branch
        ? pending
        : pending.filter((item) => item.kind === "checkout")
    ).slice(0, ROUND_SIZE);
    if (!batch.length) {
      return;
    }
    w.round = batch.map(({ id, version }) => ({ id, version }));
    this.activity(w);
    this.host.investigate(
      `Babysit stewardship wake-up for ${w.pr.target.url}. This is extension-authored, not a user reply. Inspect the active watch with babysit_work before acting. If it is stopped or there is no current work, do not continue.`,
    );
  }

  userMessage() {
    // Pi can deliver a queued user input before the current run settles.
    this.releaseTurn();
  }

  settled() {
    const w = this.releaseTurn();
    if (w?.work.pending.length) {
      this.schedule(w, EVENT_DELAY);
    }
  }

  private releaseTurn() {
    this.#turnWatch = undefined;
    const w = this.#watch;
    if (!w) {
      return;
    }
    if (w.round) {
      w.work.interrupted(w.round);
      w.round = undefined;
    }
    w.progress = undefined;
    this.update(w);
    return w;
  }

  private interval(w: Watch) {
    const rate = w.gh.rate;
    const remaining =
      rate && Math.max(0, Date.parse(rate.resetAt) - Date.now());
    // Leave room in the shared account quota for investigations and other watches.
    const quotaDelay =
      rate && remaining
        ? Math.ceil((2 * remaining * w.pollCost) / Math.max(1, rate.remaining))
        : 0;
    return Math.max(POLL, w.gh.pollInterval, quotaDelay);
  }

  private schedule(w: Watch, delay: number) {
    if (w.stop.signal.aborted) {
      return;
    }
    const due = Math.max(Date.now() + delay, w.retryAt);
    if (w.due !== undefined && w.due <= due) {
      return;
    }
    clearTimeout(w.timer);
    w.due = due;
    w.timer = setTimeout(() => {
      w.due = undefined;
      void this.refresh(w);
    }, due - Date.now());
    w.timer.unref?.();
  }

  private refresh(w: Watch, full = false): Promise<void> {
    if (w.read) {
      return full ? w.read.then(() => this.refresh(w, true)) : w.read;
    }
    if (w.stop.signal.aborted || Date.now() < w.retryAt) {
      return Promise.resolve();
    }
    w.read = this.read(w, full).then(() => {
      w.read = undefined;
      if (w.wakeAgain && !w.error) {
        this.schedule(w, EVENT_DELAY);
      }
      w.wakeAgain = false;
      this.schedule(w, this.interval(w));
      this.dispatch(w);
    });
    return w.read;
  }

  private async read(w: Watch, full: boolean) {
    const { signal } = w.stop;
    try {
      let location = await locate(w.git, signal);
      if (location.branch && location.branch !== w.pr.headBranch) {
        this.end(
          w,
          "Checkout branch changed. Run `/babysit` from the matching branch to restart:",
        );
        return;
      }
      if (!full && !w.error && Date.now() - w.fullAt < FULL_POLL) {
        const { snapshot, signature } = await w.gh.observe(w.pr.target, signal);
        signal.throwIfAborted();
        w.pollCost = Math.max(1, w.gh.cost);
        if (snapshot.state !== "OPEN") {
          this.terminal(w, snapshot);
          return;
        }
        full = signature !== w.signature;
      } else {
        full = true;
      }
      if (full) {
        const { pr, signature } = await w.gh.snapshot(w.pr.target, signal);
        signal.throwIfAborted();
        if (pr.state !== "OPEN") {
          this.terminal(w, pr);
          return;
        }
        if (
          pr.id !== w.pr.id ||
          pr.headRepo !== w.pr.headRepo ||
          pr.headBranch !== w.pr.headBranch
        ) {
          this.end(
            w,
            "PR identity or head branch changed. Reattach to the matching checkout:",
          );
          return;
        }
        location = await locate(w.git, signal);
        signal.throwIfAborted();
        if (location.branch && location.branch !== pr.headBranch) {
          this.end(
            w,
            "Checkout branch changed. Run `/babysit` from the matching branch to restart:",
          );
          return;
        }
        if (location.branch) {
          await verifyCheckout(w.git, location, pr, signal);
        }
        signal.throwIfAborted();
        if (ciEvidence(pr) !== ciEvidence(w.pr)) {
          w.ciSince = Date.now();
        }
        w.pr = pr;
        w.signature = signature;
        w.fullAt = Date.now();
      }
      w.location = location;
      w.error = undefined;
      w.failures = 0;
      w.retryAt = 0;
      this.update(w);
    } catch (error) {
      if (signal.aborted) {
        return;
      }
      w.error = explain(error);
      const delay = Math.min(POLL * 2 ** w.failures++, 240_000);
      w.retryAt = Math.max(
        Date.now() + delay,
        error instanceof CommandError ? (error.retryAt ?? 0) : 0,
      );
      clearTimeout(w.timer);
      w.due = undefined;
      this.activity(w);
      if (w.failures === 2) {
        this.host.send(
          `**Babysit:** Can't refresh ${link(w.pr)} yet. ${literal(w.error, 240)}. Retrying; the last snapshot is stale.`,
        );
      }
    }
  }

  private terminal(w: Watch, pr: Snapshot) {
    this.end(w, pr.state === "MERGED" ? "Merged" : "Closed without merge:");
  }

  private current(id?: string) {
    const w = this.#watch;
    if (!w || (id !== undefined && id !== w.id)) {
      throw new Error("This Babysit watch is no longer active.");
    }
    this.#turnWatch = w.id;
    return w;
  }

  inspect(offset: number) {
    const w = this.current();
    const { discussions, checks, ...pr } = w.pr;
    const work = w.work.items.sort(
      (a, b) => Number(Boolean(a.disposition)) - Number(Boolean(b.disposition)),
    );
    return {
      watch: w.id,
      pr,
      checkout: w.location,
      stale: w.error,
      blocker: this.blocker(w),
      previouslyDelegatedAuthority: w.authority,
      ci: {
        reported: checks.length,
        missing: checkGates(w.pr).missing,
        pending: checks.filter((check) => check.state === "pending").length,
      },
      work: work
        .slice(offset, offset + ROUND_SIZE)
        .map(({ evidence: _evidence, attempts: _attempts, ...entry }) => ({
          ...entry,
          check:
            entry.kind === "check"
              ? checks.find((check) => entry.id === `check:${check.id}`)
              : undefined,
        })),
      nextOffset:
        offset + ROUND_SIZE < work.length ? offset + ROUND_SIZE : undefined,
      recentlyCompleted: w.completed,
      handoffAvailable: work.some((item) => item.id === "handoff"),
      discussionCount: discussions.length,
    };
  }

  discussion(id: string, discussion: string, offset: number) {
    const w = this.current(id);
    const item = w.pr.discussions.find((entry) => entry.id === discussion);
    if (!item) {
      throw new Error("No discussion with that ID in the current snapshot.");
    }
    const { comments, diffHunk, ...meta } = item;
    return {
      ...meta,
      diffHunk: diffHunk?.slice(0, 3500),
      comments: comments
        .slice(offset, offset + 8)
        .map(({ body, ...comment }) => ({
          ...comment,
          body: body?.slice(0, 3000),
          truncated: body && body.length > 3000,
        })),
      nextOffset: offset + 8 < comments.length ? offset + 8 : undefined,
    };
  }

  progress(id: string, summary: string) {
    const w = this.current(id);
    w.progress = compact(summary, 170);
    this.activity(w);
  }

  report(
    id: string,
    items: Report[],
    {
      completed,
      authority,
      followUp,
    }: { completed?: string; authority?: string; followUp?: FollowUp } = {},
  ) {
    const w = this.current(id);
    if (
      items.some(
        (item) => item.id === "handoff" && item.disposition === "assessed",
      )
    ) {
      throw new Error(
        "Use the handoff operation to finish a freshly assessed merge-ready watch.",
      );
    }
    w.work.report(items, followUp);
    if (completed) {
      w.completed = [...w.completed, compact(completed, 240)].slice(-5);
    }
    if (authority !== undefined) {
      w.authority = compact(authority, 1000) || undefined;
    }
    this.update(w);
  }

  async reconcile(id: string, signal: AbortSignal) {
    const w = this.current(id);
    signal.throwIfAborted();
    await this.refresh(w, true);
    signal.throwIfAborted();
    this.current(id);
    if (w.error) {
      throw new Error(
        `GitHub evidence is stale: ${w.error}. Wait for the refresh to recover before acting.`,
      );
    }
    return this.inspect(0);
  }

  async handoff(id: string, version: string, signal: AbortSignal) {
    const w = this.current(id);
    const eligible = () =>
      w.work.items.find((item) => item.id === "handoff")?.version === version;
    if (!eligible()) {
      throw new Error("No current merge handoff to complete.");
    }
    await this.reconcile(id, signal);
    signal.throwIfAborted();
    this.current(id);
    if (!eligible()) {
      throw new Error(
        "Evidence changed. Inspect Babysit again before handing off.",
      );
    }
    const { pr } = w;
    this.#handoff = {
      id,
      pr,
      evidence: seal(pr, w.signature),
      gh: w.gh,
      stop: new AbortController(),
    };
    const watching = pr.queue === "required";
    if (watching) {
      w.work.report([
        {
          id: "handoff",
          version,
          disposition: "awaiting-user",
          summary: "Ready to enqueue; waiting for your decision.",
        },
      ]);
      this.activity(w);
    } else {
      this.detach(w);
    }
    return {
      watch: id,
      watching,
      target: pr.target,
      nodeId: pr.id,
      head: pr.head,
      base: pr.base,
      queue: pr.queue,
      mergeMethod: pr.mergeMethod,
    };
  }

  async validate(head: string, signal: AbortSignal) {
    const h = this.#handoff;
    if (!h || h.pr.head !== head) {
      throw new Error(
        "No current handoff for that full published SHA. Run /babysit to reassess.",
      );
    }
    this.#turnWatch = h.id;
    const validation = AbortSignal.any([h.stop.signal, signal]);
    const active = this.#watch;
    let pr: Snapshot;
    let signature: string;
    if (active?.id === h.id) {
      await this.reconcile(active.id, signal);
      ({ pr, signature } = active);
    } else {
      ({ pr, signature } = await h.gh.snapshot(h.pr.target, validation));
    }
    signal.throwIfAborted();
    if (
      this.#handoff !== h ||
      seal(pr, signature) !== h.evidence ||
      pr.autoMerge ||
      readiness(pr, true)
    ) {
      throw new Error(
        "The merge handoff is stale. Run /babysit to reassess; do not merge or enqueue on the earlier decision.",
      );
    }
    return {
      target: pr.target,
      nodeId: pr.id,
      head: pr.head,
      base: pr.base,
      queue: pr.queue,
      mergeMethod: pr.mergeMethod,
    };
  }
}
