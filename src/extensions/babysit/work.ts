import type { Location } from "./checkout";
import { checkGates, compact, fingerprint, type Snapshot } from "./state";

export type Disposition =
  | "assessed"
  | "awaiting-user"
  | "awaiting-external"
  | "blocked";
export type Report = {
  id: string;
  version: string;
  disposition: Disposition;
  summary: string;
};
export type FollowUp = {
  summary: string;
  disposition: Exclude<Disposition, "assessed">;
};
type Evidence = {
  id: string;
  kind:
    | "check"
    | "review"
    | "checkout"
    | "conflict"
    | "ci"
    | "handoff"
    | "follow-up";
  evidence: string;
  title: string;
};
export type WorkItem = Evidence & {
  version: string;
  disposition?: Disposition;
  summary?: string;
  attempts: number;
};

export function outstanding(
  pr: Snapshot,
  location: Location,
  waitingForCI: boolean,
): Evidence[] {
  const items: Evidence[] = [];
  if (!location.branch || location.head !== pr.head) {
    items.push({
      id: "checkout",
      kind: "checkout",
      evidence: fingerprint([location, pr.head, pr.base]),
      title: location.branch
        ? "Reconcile local and published revisions"
        : "Checkout is detached or in a Git operation",
    });
  }
  if (pr.conflict === "CONFLICTING" || pr.gates === "BEHIND") {
    items.push({
      id: "conflict",
      kind: "conflict",
      evidence: fingerprint([pr.head, pr.base, pr.conflict, pr.gates]),
      title: "Assess branch update or merge conflict",
    });
  }
  const { enforced, relevant } = checkGates(pr);
  for (const check of pr.checks) {
    if (check.state === "fail") {
      const impact = !enforced
        ? "Blocking (no required checks)"
        : relevant.includes(check)
          ? "Blocking (required)"
          : "Non-blocking (optional)";
      items.push({
        id: `check:${check.id}`,
        kind: "check",
        evidence: fingerprint([pr.head, check, impact]),
        title: `${impact}: ${compact(check.name, 100)}`,
      });
    }
  }
  for (const discussion of pr.discussions) {
    if (
      discussion.resolved ||
      discussion.state === "DISMISSED" ||
      (discussion.kind !== "thread" &&
        discussion.state !== "CHANGES_REQUESTED" &&
        !discussion.comments[0]?.body?.trim())
    ) {
      continue;
    }
    items.push({
      id: `review:${discussion.id}`,
      kind: "review",
      evidence: discussion.version,
      title: `Assess ${discussion.kind === "thread" ? "review thread" : discussion.kind} from ${compact(discussion.comments[0]?.author?.login ?? "unknown author", 80)}`,
    });
  }
  if (waitingForCI && pr.workflows === "unknown") {
    items.push({
      id: "ci",
      kind: "ci",
      evidence: fingerprint([pr.head, pr.workflowNote]),
      title: compact(pr.workflowNote ?? "CI evidence is unavailable"),
    });
  }
  return items;
}

export class Work {
  #items = new Map<string, WorkItem>();
  #version = 0;
  #revision?: string;

  get items() {
    return [...this.#items.values()];
  }
  get pending() {
    return this.items.filter((item) => !item.disposition);
  }

  update(evidence: Evidence[], revision: string) {
    const previous = this.#items;
    const retained = this.items.filter(
      (item) =>
        item.kind === "handoff" ||
        (item.kind === "follow-up" && item.disposition !== "assessed"),
    );
    const moved = this.#revision !== revision;
    this.#items = new Map(
      [...evidence, ...retained].map((entry) => {
        const existing = previous.get(entry.id);
        if (existing?.evidence === entry.evidence) {
          if (!moved) {
            return [entry.id, existing];
          }
          // Reject reports based on the old revision. Keep outcomes for unchanged
          // evidence, but revisit pending decisions that could depend on the head.
          const disposition =
            existing.disposition === "awaiting-user"
              ? undefined
              : existing.disposition;
          return [
            entry.id,
            {
              ...existing,
              version: String(++this.#version),
              attempts: 0,
              disposition,
            },
          ];
        }
        return [
          entry.id,
          { ...entry, version: String(++this.#version), attempts: 0 },
        ];
      }),
    );
    this.#revision = revision;
  }

  offerHandoff(evidence?: string) {
    if (!evidence) {
      this.#items.delete("handoff");
    } else if (this.#items.get("handoff")?.evidence !== evidence) {
      this.#items.set("handoff", {
        id: "handoff",
        kind: "handoff",
        evidence,
        title: "Assess final merge handoff",
        version: String(++this.#version),
        attempts: 0,
      });
    }
  }

  report(reports: Report[], followUp?: FollowUp) {
    if (
      followUp &&
      this.items.filter((item) => item.kind === "follow-up").length >= 32
    ) {
      throw new Error(
        "Too many open follow-ups. Resolve or consolidate existing follow-ups first.",
      );
    }
    const items = reports.map((report) => {
      const item = this.#items.get(report.id);
      if (!item || item.version !== report.version) {
        throw new Error(
          `Work changed: ${report.id}. Inspect again before reporting.`,
        );
      }
      return item;
    });
    for (const [index, report] of reports.entries()) {
      Object.assign(items[index], {
        disposition: report.disposition,
        summary: compact(report.summary, 320),
      });
    }
    if (followUp) {
      const version = String(++this.#version);
      const id = `follow-up:${version}`;
      const summary = compact(followUp.summary, 320);
      this.#items.set(id, {
        id,
        kind: "follow-up",
        version,
        evidence: id,
        title: summary,
        summary,
        disposition: followUp.disposition,
        attempts: 0,
      });
    }
  }

  interrupted(dispatched: Pick<WorkItem, "id" | "version">[]) {
    for (const { id, version } of dispatched) {
      const item = this.#items.get(id);
      if (item?.version !== version || item.disposition) {
        continue;
      }
      if (++item.attempts >= 2) {
        item.disposition = "blocked";
        item.summary =
          "The investigation ended twice without an outcome. Ask the agent to continue.";
      }
    }
  }
}
