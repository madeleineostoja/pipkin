import { z } from "zod";
import {
  compact,
  fingerprint,
  parseTarget,
  type Check,
  type Discussion,
  type Snapshot,
  type Target,
} from "./state";

export type Exec = (
  file: string,
  args: string[],
  options: {
    cwd: string;
    signal?: AbortSignal;
    timeout?: number;
    maxBuffer?: number;
  },
) => Promise<{
  stdout: string;
  stderr: string;
  code: number;
  killed?: boolean;
}>;
export type Call = (
  file: string,
  args: string[],
  signal: AbortSignal,
) => Promise<string>;

export class CommandError extends Error {
  constructor(
    message: string,
    readonly retryAt?: number,
  ) {
    super(message);
  }
}

function unpack(stdout: string): {
  headers: Map<string, string>;
  body: string;
} {
  const headers = new Map<string, string>();
  const separator = /\r?\n\r?\n/.exec(stdout);
  if (!stdout.startsWith("HTTP/") || !separator) {
    return { headers, body: stdout };
  }
  for (const line of stdout.slice(0, separator.index).split(/\r?\n/).slice(1)) {
    const colon = line.indexOf(":");
    if (colon > 0) {
      headers.set(
        line.slice(0, colon).toLowerCase(),
        line.slice(colon + 1).trim(),
      );
    }
  }
  return { headers, body: stdout.slice(separator.index + separator[0].length) };
}

function retryAt(
  headers: Map<string, string>,
  message: string,
): number | undefined {
  const after = headers.get("retry-after");
  if (after && /^\d+$/.test(after)) {
    return Date.now() + Number(after) * 1000;
  }
  const reset = Number(headers.get("x-ratelimit-reset"));
  if (headers.get("x-ratelimit-remaining") === "0" && reset > 0) {
    return reset * 1000;
  }
  if (/rate limit|HTTP 429/i.test(message)) {
    return Date.now() + 60_000;
  }
}

export function command(exec: Exec, cwd: string): Call {
  return async (file, args, signal) => {
    signal.throwIfAborted();
    const result = await exec(file, args, {
      cwd,
      signal,
      timeout: 25_000,
      maxBuffer: 8 * 1024 * 1024,
    });
    signal.throwIfAborted();
    if (result.code !== 0 || result.killed) {
      const { headers, body } = unpack(result.stdout);
      const message =
        compact(result.stderr || body, 270) ||
        `${file} exited with code ${result.code}.`;
      throw new CommandError(message, retryAt(headers, message));
    }
    return result.stdout;
  };
}

const oid = z.string().regex(/^[0-9a-f]{40}$/);
const page = z.object({
  hasNextPage: z.boolean(),
  endCursor: z.string().nullable(),
});
const connection = <T extends z.ZodType>(node: T) =>
  z.object({ nodes: z.array(node.nullable()), pageInfo: page });
const comment = z.object({
  id: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  url: z.string(),
  author: z.object({ login: z.string(), __typename: z.string() }).nullable(),
  body: z.string().optional(),
});
const review = comment.extend({ state: z.string() });
const reply = comment.extend({ diffHunk: z.string().optional() });
const thread = z.object({
  id: z.string(),
  isResolved: z.boolean(),
  isOutdated: z.boolean(),
  path: z.string(),
  line: z.number().nullable(),
  originalLine: z.number().nullable(),
  comments: connection(reply),
});
const reviewer = z.object({
  requestedReviewer: z
    .object({
      login: z.string().optional(),
      slug: z.string().optional(),
      organization: z.object({ login: z.string() }).optional(),
    })
    .nullable(),
});
const check = z.discriminatedUnion("__typename", [
  z.object({
    __typename: z.literal("CheckRun"),
    id: z.string(),
    name: z.string(),
    detailsUrl: z.string().nullable(),
    checkSuite: z
      .object({ app: z.object({ slug: z.string().nullable() }).nullable() })
      .nullable(),
    status: z.string(),
    conclusion: z.string().nullable(),
    isRequired: z.boolean(),
  }),
  z.object({
    __typename: z.literal("StatusContext"),
    id: z.string(),
    context: z.string(),
    targetUrl: z.string().nullable(),
    state: z.string(),
    isRequired: z.boolean(),
  }),
]);
const rule = z.object({ type: z.string(), parameters: z.unknown() });
const requiredStatusChecks = z.object({
  requiredStatusChecks: z.array(z.object({ context: z.string() })),
});
const pullRequestRequirements = z.object({
  requiredApprovingReviewCount: z.number(),
  requireLastPushApproval: z.boolean(),
});
const pull = z.object({
  id: z.string(),
  title: z.string(),
  headRefOid: oid,
  baseRefOid: oid,
  headRefName: z.string(),
  baseRefName: z.string(),
  headRepository: z.object({ nameWithOwner: z.string() }).nullable(),
  state: z.enum(["OPEN", "CLOSED", "MERGED"]),
  isDraft: z.boolean(),
  mergeable: z.enum(["MERGEABLE", "CONFLICTING", "UNKNOWN"]),
  mergeStateStatus: z.string(),
  isInMergeQueue: z.boolean(),
  isMergeQueueEnabled: z.boolean(),
  autoMergeRequest: z.object({ enabledAt: z.string() }).nullable(),
  reviewDecision: z
    .enum(["APPROVED", "CHANGES_REQUESTED", "REVIEW_REQUIRED"])
    .nullable(),
  baseRef: z
    .object({
      refUpdateRule: z
        .object({
          requiredStatusCheckContexts: z.array(z.string()).nullable(),
          requiredApprovingReviewCount: z.number().nullable(),
        })
        .nullable(),
      rules: z.object({ nodes: z.array(rule), pageInfo: page }).nullish(),
    })
    .nullable(),
  commits: z.object({
    nodes: z.array(
      z
        .object({
          commit: z.object({
            oid,
            statusCheckRollup: z
              .object({
                contexts: connection(check).optional(),
              })
              .nullable(),
          }),
        })
        .nullable(),
    ),
  }),
  comments: connection(comment).optional(),
  reviews: connection(review).optional(),
  reviewThreads: connection(thread).optional(),
  reviewRequests: connection(reviewer).optional(),
});
const repository = z.object({
  nameWithOwner: z.string(),
  squashMergeAllowed: z.boolean(),
  rebaseMergeAllowed: z.boolean(),
  mergeCommitAllowed: z.boolean(),
  pullRequest: pull.nullable(),
});
const rate = z.object({
  cost: z.number(),
  remaining: z.number(),
  resetAt: z.string(),
});
const connections = [
  "rules",
  "contexts",
  "comments",
  "reviews",
  "reviewThreads",
  "reviewRequests",
] as const;
const commentFields =
  "id createdAt updatedAt url author { login __typename } body @include(if:$detail)";
const replyFields = `${commentFields} diffHunk @include(if:$detail)`;
const query = `query($owner: String!, $repo: String!, $number: Int!, $detail: Boolean!, ${connections.map((name) => `$${name}: Boolean!, $${name}After: String`).join(", ")}) {
 rateLimit { cost remaining resetAt }
 repository(owner:$owner,name:$repo) {
  nameWithOwner squashMergeAllowed rebaseMergeAllowed mergeCommitAllowed
  pullRequest(number:$number) {
   id title state isDraft mergeable mergeStateStatus isInMergeQueue isMergeQueueEnabled autoMergeRequest { enabledAt }
   headRefOid baseRefOid headRefName baseRefName headRepository { nameWithOwner } reviewDecision
   baseRef {
    refUpdateRule { requiredStatusCheckContexts requiredApprovingReviewCount }
    rules(first:100,after:$rulesAfter) @include(if:$rules) {
     pageInfo { hasNextPage endCursor }
     nodes { type parameters {
      ... on RequiredStatusChecksParameters { requiredStatusChecks { context } }
      ... on PullRequestParameters { requiredApprovingReviewCount requireLastPushApproval }
     } }
    }
   }
   commits(last:1) { nodes { commit { oid statusCheckRollup { contexts(first:100,after:$contextsAfter) @include(if:$contexts) {
    pageInfo { hasNextPage endCursor } nodes { __typename
     ... on CheckRun { id name detailsUrl status conclusion isRequired(pullRequestNumber:$number) checkSuite { app { slug } } }
     ... on StatusContext { id context targetUrl state isRequired(pullRequestNumber:$number) }
    }
   } } } } }
   comments(first:100,after:$commentsAfter) @include(if:$comments) { pageInfo { hasNextPage endCursor } nodes { ${commentFields} } }
   reviews(first:100,after:$reviewsAfter) @include(if:$reviews) { pageInfo { hasNextPage endCursor } nodes { ${commentFields} state } }
   reviewThreads(first:100,after:$reviewThreadsAfter) @include(if:$reviewThreads) { pageInfo { hasNextPage endCursor } nodes {
    id isResolved isOutdated path line originalLine
    comments(first:30) { pageInfo { hasNextPage endCursor } nodes { ${replyFields} } }
   } }
   reviewRequests(first:100,after:$reviewRequestsAfter) @include(if:$reviewRequests) { pageInfo { hasNextPage endCursor } nodes { requestedReviewer { ... on User { login } ... on Team { slug organization { login } } } } }
  }
 }
}`;
const threadQuery = `query($id: ID!, $after: String!, $detail: Boolean!) {
 rateLimit { cost remaining resetAt }
 node(id:$id) { ... on PullRequestReviewThread {
  comments(first:100,after:$after) { pageInfo { hasNextPage endCursor } nodes { ${replyFields} } }
 } }
}`;

function normalizeCheck(item: z.infer<typeof check>): Check {
  const isRun = item.__typename === "CheckRun";
  const state = isRun
    ? item.status !== "COMPLETED"
      ? "pending"
      : ["SUCCESS", "NEUTRAL", "SKIPPED"].includes(item.conclusion ?? "")
        ? "pass"
        : "fail"
    : item.state === "SUCCESS"
      ? "pass"
      : ["PENDING", "EXPECTED"].includes(item.state)
        ? "pending"
        : "fail";
  return {
    id: item.id,
    name: isRun ? item.name : item.context,
    state,
    required: item.isRequired,
    actions: isRun && item.checkSuite?.app?.slug === "github-actions",
    url: (isRun ? item.detailsUrl : item.targetUrl) ?? undefined,
  };
}

function cursor(info: z.infer<typeof page>, previous?: string) {
  if (!info.hasNextPage) {
    return undefined;
  }
  if (!info.endCursor || info.endCursor === previous) {
    throw new Error("GitHub did not advance its result cursor.");
  }
  return info.endCursor;
}

function version(meta: unknown, comments: z.infer<typeof comment>[]) {
  return fingerprint([
    meta,
    comments.map(({ id, updatedAt, author }) => [id, updatedAt, author]),
  ]);
}

export class GitHub {
  rate?: z.infer<typeof rate>;
  cost = 0;
  pollInterval = 0;

  constructor(private call: Call) {}

  private async api(args: string[], signal: AbortSignal): Promise<unknown> {
    // gh's slurp wraps pages in a JSON array, but includes HTTP headers *inside*
    // that array with --include. Only single-response calls request headers.
    const stdout = await this.call(
      "gh",
      [
        "api",
        "--hostname",
        "github.com",
        ...(!args.includes("--slurp") ? ["--include"] : []),
        ...args,
      ],
      signal,
    );
    const { headers, body } = unpack(stdout);
    const seconds = Number(headers.get("x-poll-interval"));
    if (seconds > 0) {
      this.pollInterval = Math.max(this.pollInterval, seconds * 1000);
    }
    return JSON.parse(body);
  }

  private budget(value: z.infer<typeof rate> | undefined) {
    if (!value) {
      return;
    }
    this.rate = value;
    this.cost += value.cost;
    if (value.remaining === 0) {
      throw new CommandError(
        "GitHub GraphQL quota exhausted",
        Date.parse(value.resetAt),
      );
    }
  }

  async discover(signal: AbortSignal): Promise<Target> {
    const result = await this.call(
      "gh",
      ["pr", "view", "--json", "url"],
      signal,
    );
    return parseTarget(
      z.object({ url: z.string() }).parse(JSON.parse(result)).url,
    );
  }

  async verifyUnique(pr: Snapshot, signal: AbortSignal) {
    const results = z
      .array(z.array(z.object({ number: z.number() })))
      .parse(
        await this.api(
          [
            `repos/${pr.target.owner}/${pr.target.repo}/pulls`,
            "--method",
            "GET",
            "--paginate",
            "--slurp",
            "-f",
            "state=open",
            "-f",
            `head=${pr.headRepo.split("/")[0]}:${pr.headBranch}`,
          ],
          signal,
        ),
      )
      .flat();
    if (results.length !== 1 || results[0].number !== pr.target.number) {
      throw new Error(
        "The branch does not identify exactly one open PR in this repository. Pass its PR URL explicitly.",
      );
    }
  }

  async observe(target: Target, signal: AbortSignal, detail = false) {
    this.cost = 0;
    const next = new Map<(typeof connections)[number], string | undefined>(
      connections.map((name) => [name, undefined]),
    );
    const checks = new Map<string, Check>();
    const discussions = new Map<string, Discussion>();
    const reviewers = new Set<string>();
    const requiredChecks = new Set<string>();
    let rulesetApprovalRequired = false;
    let initial:
      | { repo: z.infer<typeof repository>; pr: z.infer<typeof pull> }
      | undefined;
    while (next.size) {
      const params = connections.flatMap((name) => [
        "-F",
        `${name}=${next.has(name)}`,
        ...(next.get(name) ? ["-f", `${name}After=${next.get(name)}`] : []),
      ]);
      const { data } = z
        .object({
          data: z.object({
            repository: repository.nullable(),
            rateLimit: rate.optional(),
          }),
        })
        .parse(
          await this.api(
            [
              "graphql",
              "-f",
              `query=${query}`,
              "-f",
              `owner=${target.owner}`,
              "-f",
              `repo=${target.repo}`,
              "-F",
              `number=${target.number}`,
              "-F",
              `detail=${detail}`,
              ...params,
            ],
            signal,
          ),
        );
      this.budget(data.rateLimit);
      const repo = data.repository;
      const pr = repo?.pullRequest;
      if (!repo || !pr) {
        throw new Error("GitHub could not find that PR or grant access to it.");
      }
      if (!initial) {
        initial = { repo, pr };
      } else if (
        pr.id !== initial.pr.id ||
        pr.headRefOid !== initial.pr.headRefOid ||
        pr.baseRefOid !== initial.pr.baseRefOid ||
        pr.baseRefName !== initial.pr.baseRefName ||
        pr.state !== initial.pr.state
      ) {
        throw new Error("The PR changed while fetching its status; retrying.");
      }
      if (pr.state !== "OPEN") {
        break;
      }
      const commit = pr.commits.nodes[0]?.commit;
      if (commit?.oid !== pr.headRefOid) {
        throw new Error(
          "GitHub has not returned check status for the current PR head yet.",
        );
      }
      const rules = pr.baseRef?.rules;
      // An empty connection is valid (including on Free private repos); an
      // unavailable connection does not establish that no rules apply.
      if (next.has("rules") && !rules) {
        throw new Error("GitHub did not return rules for the PR base branch.");
      }
      const pages = {
        ...pr,
        rules,
        contexts: commit.statusCheckRollup?.contexts,
      };
      for (const name of next.keys()) {
        const info = pages[name]?.pageInfo;
        const after = info && cursor(info, next.get(name));
        if (after) {
          next.set(name, after);
        } else {
          next.delete(name);
        }
      }
      for (const { type, parameters } of rules?.nodes ?? []) {
        if (type === "REQUIRED_STATUS_CHECKS") {
          for (const { context } of requiredStatusChecks.parse(parameters)
            .requiredStatusChecks) {
            requiredChecks.add(context);
          }
        } else if (type === "PULL_REQUEST") {
          const requirements = pullRequestRequirements.parse(parameters);
          rulesetApprovalRequired ||= Boolean(
            requirements.requiredApprovingReviewCount ||
            requirements.requireLastPushApproval,
          );
        }
      }
      for (const row of pages.contexts?.nodes ?? []) {
        if (row) {
          checks.set(row.id, normalizeCheck(row));
        }
      }
      const add = (
        row: z.infer<typeof comment>,
        kind: "conversation" | "review",
        state?: string,
      ) => {
        const comments = [row];
        discussions.set(row.id, {
          id: row.id,
          kind,
          state,
          url: row.url,
          comments,
          version: version(state ?? null, comments),
        });
      };
      for (const row of pr.comments?.nodes ?? []) {
        if (row) {
          add(row, "conversation");
        }
      }
      for (const row of pr.reviews?.nodes ?? []) {
        if (row && row.state !== "PENDING") {
          add(row, "review", row.state);
        }
      }
      for (const row of pr.reviewThreads?.nodes ?? []) {
        if (!row) {
          continue;
        }
        const comments = row.comments.nodes.filter((item) => item !== null);
        const firstPage = comments.length;
        let after =
          row.isResolved && !detail ? undefined : cursor(row.comments.pageInfo);
        while (after) {
          const { data } = z
            .object({
              data: z.object({
                rateLimit: rate.optional(),
                node: z.object({ comments: connection(reply) }),
              }),
            })
            .parse(
              await this.api(
                [
                  "graphql",
                  "-f",
                  `query=${threadQuery}`,
                  "-f",
                  `id=${row.id}`,
                  "-f",
                  `after=${after}`,
                  "-F",
                  `detail=${detail}`,
                ],
                signal,
              ),
            );
          this.budget(data.rateLimit);
          comments.push(
            ...data.node.comments.nodes.filter((item) => item !== null),
          );
          after = cursor(data.node.comments.pageInfo, after);
        }
        const first = comments[0];
        if (!first) {
          continue;
        }
        const meta = {
          resolved: row.isResolved,
          outdated: row.isOutdated,
          path: row.path,
          line: row.line,
          originalLine: row.originalLine,
        };
        discussions.set(row.id, {
          id: row.id,
          kind: "thread",
          url: first.url,
          ...meta,
          comments,
          diffHunk: first.diffHunk,
          version: version(
            meta,
            row.isResolved ? comments.slice(0, firstPage) : comments,
          ),
        });
      }
      for (const row of pr.reviewRequests?.nodes ?? []) {
        const person = row?.requestedReviewer;
        reviewers.add(
          person?.login ??
            (person?.organization && person.slug
              ? `${person.organization.login}/${person.slug}`
              : "unknown reviewer"),
        );
      }
    }
    if (!initial) {
      throw new Error("No GitHub snapshot received.");
    }
    const { pr, repo } = initial;
    const classic = pr.baseRef?.refUpdateRule;
    for (const name of classic?.requiredStatusCheckContexts ?? []) {
      requiredChecks.add(name);
    }
    const snapshot: Snapshot = {
      target: parseTarget(
        `https://github.com/${repo.nameWithOwner}/pull/${target.number}`,
      ),
      id: pr.id,
      title: pr.title,
      head: pr.headRefOid,
      headRepo: pr.headRepository?.nameWithOwner ?? "",
      headBranch: pr.headRefName,
      base: pr.baseRefOid,
      baseBranch: pr.baseRefName,
      state: pr.state,
      draft: pr.isDraft,
      conflict: pr.mergeable,
      gates: pr.mergeStateStatus,
      autoMerge: Boolean(pr.autoMergeRequest),
      queue: pr.isInMergeQueue
        ? "queued"
        : pr.isMergeQueueEnabled
          ? "required"
          : "none",
      review: pr.reviewDecision,
      // GitHub's PR-level decision accounts for whether code-owner review
      // applies to the changed files.
      approvalRequired: Boolean(
        rulesetApprovalRequired ||
        classic?.requiredApprovingReviewCount ||
        pr.reviewDecision === "REVIEW_REQUIRED",
      ),
      reviewers: [...reviewers].sort(),
      requiredChecks: [...requiredChecks].sort(),
      workflows: "none",
      checks: [...checks.values()].sort((a, b) => a.id.localeCompare(b.id)),
      discussions: [...discussions.values()].sort((a, b) =>
        a.id.localeCompare(b.id),
      ),
      mergeMethod: repo.squashMergeAllowed
        ? "squash"
        : repo.rebaseMergeAllowed
          ? "rebase"
          : repo.mergeCommitAllowed
            ? "merge"
            : undefined,
    };
    const signature = fingerprint({
      ...snapshot,
      discussions: snapshot.discussions.map(({ id, version }) => [id, version]),
    });
    return { snapshot, signature };
  }

  async snapshot(target: Target, signal: AbortSignal) {
    const { snapshot: pr, signature } = await this.observe(
      target,
      signal,
      true,
    );
    if (
      pr.state === "OPEN" &&
      !pr.requiredChecks.length &&
      !pr.checks.some((check) => check.required)
    ) {
      Object.assign(pr, await this.workflowEvidence(pr, signal));
    }
    return { pr, signature };
  }

  private async workflowEvidence(
    pr: Snapshot,
    signal: AbortSignal,
  ): Promise<Pick<Snapshot, "workflows" | "workflowNote">> {
    const repos = [
      ...new Set(
        [`${pr.target.owner}/${pr.target.repo}`, pr.headRepo].filter(Boolean),
      ),
    ];
    const runs = z.array(
      z.object({
        workflow_runs: z.array(
          z.object({ status: z.string(), head_branch: z.string().nullable() }),
        ),
      }),
    );
    const workflows = z.array(
      z.object({ workflows: z.array(z.object({ state: z.string() })) }),
    );
    try {
      for (const repo of repos) {
        const pages = runs.parse(
          await this.api(
            [
              `repos/${repo}/actions/runs`,
              "--method",
              "GET",
              "--paginate",
              "--slurp",
              "-f",
              `head_sha=${pr.head}`,
            ],
            signal,
          ),
        );
        if (
          pages.some((page) =>
            page.workflow_runs.some(
              (run) =>
                run.head_branch === pr.headBranch && run.status !== "completed",
            ),
          )
        ) {
          return { workflows: "pending" };
        }
      }
      if (pr.checks.some((check) => check.actions)) {
        return { workflows: "settled" };
      }
      for (const repo of repos) {
        const pages = workflows.parse(
          await this.api(
            [`repos/${repo}/actions/workflows`, "--paginate", "--slurp"],
            signal,
          ),
        );
        if (
          pages.some((page) =>
            page.workflows.some((row) => row.state === "active"),
          )
        ) {
          return {
            workflows: "unknown",
            workflowNote:
              "Active workflows have not reported checks for this revision",
          };
        }
      }
      return { workflows: pr.checks.length ? "settled" : "none" };
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof CommandError && error.retryAt === undefined) {
        return {
          workflows: "unknown",
          workflowNote: `Cannot read Actions evidence: ${compact(error.message)}`,
        };
      }
      throw error;
    }
  }
}
