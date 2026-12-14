import { createHash } from "node:crypto";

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
  actions: boolean;
  url?: string;
};

export type Comment = {
  id: string;
  createdAt: string;
  updatedAt: string;
  url: string;
  author: { login: string; __typename: string } | null;
  body?: string;
};

export type Discussion = {
  id: string;
  kind: "conversation" | "review" | "thread";
  version: string;
  url: string;
  comments: Comment[];
  state?: string;
  resolved?: boolean;
  outdated?: boolean;
  path?: string;
  line?: number | null;
  originalLine?: number | null;
  diffHunk?: string;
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
  requiredChecks: string[];
  workflows: "none" | "settled" | "pending" | "unknown";
  workflowNote?: string;
  checks: Check[];
  discussions: Discussion[];
  mergeMethod?: "squash" | "rebase" | "merge";
};

export function fingerprint(value: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(value))
    .digest("hex")
    .slice(0, 24);
}

export function checkGates(pr: Snapshot) {
  const enforced =
    pr.requiredChecks.length > 0 || pr.checks.some((check) => check.required);
  const relevant = enforced
    ? pr.checks.filter(
        (check) => check.required || pr.requiredChecks.includes(check.name),
      )
    : pr.checks;
  const missing = pr.requiredChecks.filter(
    (name) => !relevant.some((check) => check.name === name),
  );
  return { enforced, relevant, missing };
}

export function ciEvidence(pr: Snapshot): string {
  return fingerprint([pr.head, pr.base, pr.workflows, pr.checks]);
}

export function readiness(
  pr: Snapshot,
  ciSettled: boolean,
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
    return "Required or fallback checks are failing";
  }
  if (!enforced && pr.workflows === "unknown") {
    return pr.workflowNote ?? "CI evidence is unavailable";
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
  if (!["CLEAN", "UNSTABLE"].includes(pr.gates)) {
    return "Waiting for GitHub merge requirements";
  }
}

export function parseTarget(input: string): Target {
  const match =
    /^https:\/\/github\.com\/([a-z\d][a-z\d-]*)\/([a-z\d_.-]+)\/pull\/([1-9]\d*)\/?$/i.exec(
      input,
    );
  if (!match || Number(match[3]) > 2_147_483_647) {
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
  const clean = Array.from(
    text.replace(/\p{C}/gu, " ").replace(/\s+/gu, " ").trim(),
  );
  return clean.length <= limit
    ? clean.join("")
    : `${clean.slice(0, limit - 1).join("")}…`;
}
