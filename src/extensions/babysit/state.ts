export type Target = {
  owner: string;
  repo: string;
  number: number;
  url: string;
};
export type Check = {
  id: string;
  name: string;
  state: "pass" | "pending" | "fail";
  required: boolean;
  actions?: boolean;
  url?: string;
};
export type Feedback = {
  key: string;
  version: string;
  kind: "conversation" | "review" | "thread";
  url: string;
  threadId?: string;
  commentId?: number;
  replyTo?: number;
};
export type Snapshot = {
  target: Target;
  id: string;
  title: string;
  head: string;
  headRepo: string;
  headBranch: string;
  base: string;
  baseBranch: string;
  state: "OPEN" | "CLOSED" | "MERGED";
  draft: boolean;
  conflict: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
  gates: string;
  autoMerge: boolean;
  queue: "none" | "required" | "queued";
  review: "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED" | null;
  approvalRequired: boolean;
  reviewers: string[];
  requiredChecks: Set<string>;
  workflows: "none" | "settled" | "pending" | "unknown";
  checks: Check[];
  feedback: Feedback[];
  mergeMethod?: "squash" | "rebase" | "merge";
};

export type Finding =
  | { key: string; kind: "check"; check: Check }
  | { key: string; kind: "feedback"; feedback: Feedback }
  | { key: string; kind: "rebase" };

export function findings(pr: Snapshot): Finding[] {
  return [
    ...(["CONFLICTING"].includes(pr.conflict) || pr.gates === "BEHIND"
      ? [{ key: `base:${pr.base}`, kind: "rebase" as const }]
      : []),
    ...pr.checks
      .filter((check) => check.state === "fail")
      .map((check) => ({
        key: `check:${check.id}`,
        kind: "check" as const,
        check,
      })),
    ...pr.feedback.map((feedback) => ({
      key: feedback.version,
      kind: "feedback" as const,
      feedback,
    })),
  ];
}

export function checkGates(pr: Snapshot) {
  const enforced =
    pr.requiredChecks.size > 0 || pr.checks.some((check) => check.required);
  const relevant = enforced
    ? pr.checks.filter(
        (check) => check.required || pr.requiredChecks.has(check.name),
      )
    : pr.checks;
  const missing = [...pr.requiredChecks].filter(
    (name) => !relevant.some((check) => check.name === name),
  );
  return { enforced, relevant, missing };
}

export function ciEvidence(pr: Snapshot): string {
  return JSON.stringify([
    pr.workflows,
    pr.checks.map((check) => `${check.id}:${check.state}`).sort(),
  ]);
}

export function readiness(
  pr: Snapshot,
  {
    ciSettled,
    feedbackPending,
  }: { ciSettled: boolean; feedbackPending: boolean },
): string | undefined {
  if (pr.state !== "OPEN") {
    return "PR is no longer open";
  }
  if (pr.draft || pr.gates === "DRAFT") {
    return "Waiting for the PR to leave draft";
  }
  if (pr.queue === "queued") {
    return "Waiting in the merge queue";
  }
  if (pr.conflict === "CONFLICTING") {
    return "Merge conflicts must be resolved";
  }
  if (pr.conflict === "UNKNOWN") {
    return "Waiting for GitHub to compute mergeability";
  }
  if (pr.gates === "BEHIND") {
    return "The branch must be brought up to date";
  }
  const { enforced, relevant, missing } = checkGates(pr);
  if (relevant.some((check) => check.state === "fail")) {
    return "Failing checks need a fix";
  }
  if (!enforced && pr.workflows === "unknown") {
    return "Waiting for evidence that CI has registered";
  }
  if (!enforced && pr.workflows === "pending") {
    return "Waiting for GitHub Actions workflows";
  }
  if (
    missing.length ||
    relevant.some((check) => check.state === "pending") ||
    !ciSettled
  ) {
    return "Waiting for CI";
  }
  if (pr.review === "CHANGES_REQUESTED") {
    return "Waiting for requested changes to be cleared";
  }
  if (pr.approvalRequired && pr.review !== "APPROVED") {
    return "Waiting for required approval";
  }
  if (!pr.approvalRequired && pr.reviewers.length) {
    return "Waiting for requested review";
  }
  if (feedbackPending) {
    return "Review feedback still needs attention";
  }
  if (!["CLEAN", "UNSTABLE"].includes(pr.gates)) {
    return pr.gates === "BLOCKED"
      ? "Waiting for a GitHub merge requirement"
      : "Waiting for GitHub merge status";
  }
  return undefined;
}

export function parseTarget(input: string): Target {
  const match =
    /^https:\/\/github\.com\/([a-z\d][a-z\d-]*)\/([a-z\d_.-]+)\/pull\/([1-9]\d*)\/?$/i.exec(
      input,
    );
  if (
    !match ||
    !Number.isSafeInteger(Number(match[3])) ||
    Number(match[3]) > 2_147_483_647
  ) {
    throw new Error(
      "Use a GitHub PR URL such as https://github.com/owner/repo/pull/42.",
    );
  }
  const [, owner, repo, number] = match;
  if (repo === "." || repo === "..") {
    throw new Error("Invalid GitHub repository name.");
  }
  return {
    owner,
    repo,
    number: Number(number),
    url: `https://github.com/${owner}/${repo}/pull/${number}`,
  };
}

export function compact(text: string, limit = 180): string {
  return Array.from(text.replace(/\p{C}/gu, " ").replace(/\s+/gu, " ").trim())
    .slice(0, limit)
    .join("");
}

export function facts(pr: Snapshot): string {
  const { enforced, relevant } = checkGates(pr);
  const totals = ["pass", "fail", "pending"].map(
    (state) => pr.checks.filter((check) => check.state === state).length,
  );
  const checks = pr.checks.length
    ? `${totals[0]} passed · ${totals[1]} failed · ${totals[2]} pending${enforced ? ` (${relevant.length} required reported)` : ""}`
    : "No checks reported";
  const review =
    pr.review === "APPROVED"
      ? "Approved"
      : pr.review === "CHANGES_REQUESTED"
        ? "Changes requested"
        : pr.approvalRequired
          ? "Approval required"
          : pr.reviewers.length
            ? `Requested: ${pr.reviewers.join(", ")}`
            : "No reviewer requested";
  return `Checks: ${checks}\nReview: ${compact(review)}\nMerge: ${pr.conflict === "MERGEABLE" ? "No conflicts" : pr.conflict === "CONFLICTING" ? "Conflicts" : "Not yet known"}${pr.queue === "queued" ? " · queued" : ""}`;
}

export function card(pr: Snapshot, next: string, note?: string): string {
  return [
    `${pr.target.owner}/${pr.target.repo}#${pr.target.number} — ${compact(pr.title)}`,
    pr.target.url,
    `${compact(pr.headBranch)} → ${compact(pr.baseBranch)} · ${pr.head.slice(0, 7)} · ${pr.draft ? "draft" : pr.state.toLowerCase()}`,
    "",
    facts(pr),
    `Next: ${next}`,
    note,
  ]
    .filter((line) => line !== undefined)
    .join("\n");
}
