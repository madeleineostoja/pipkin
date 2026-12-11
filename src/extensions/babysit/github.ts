import { z } from "zod";
import {
  compact,
  parseTarget,
  type Check,
  type Feedback,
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
      const detail = compact(result.stderr || result.stdout, 270);
      throw new CommandError(
        detail || `${file} exited with code ${result.code}.`,
      );
    }
    return result.stdout;
  };
}

export class CommandError extends Error {}

const oid = z.string().regex(/^[0-9a-f]{40}$/);
const nodeId = z.string().regex(/^[\w=+/-]{1,160}$/);
const sha = oid.parse;
const page = z.object({
  hasNextPage: z.boolean(),
  endCursor: z.string().nullable(),
});
const connection = <T extends z.ZodType>(node: T) =>
  z.object({ nodes: z.array(node.nullable()), pageInfo: page });
const comment = z.object({
  id: nodeId,
  databaseId: z.number().int().positive().nullable().optional(),
  updatedAt: z.string(),
  url: z.string(),
  body: z.string(),
});
const review = comment.extend({ state: z.string() });
const thread = z.object({
  id: nodeId,
  isResolved: z.boolean(),
  root: z.object({
    nodes: z.array(
      z
        .object({ databaseId: z.number().int().positive().nullable() })
        .nullable(),
    ),
  }),
  comments: z.object({ nodes: z.array(comment.nullable()) }),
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
    id: nodeId,
    name: z.string(),
    detailsUrl: z.string().nullable(),
    checkSuite: z
      .object({ app: z.object({ slug: z.string().nullable() }).nullable() })
      .optional(),
    status: z.string(),
    conclusion: z.string().nullable(),
    isRequired: z.boolean(),
  }),
  z.object({
    __typename: z.literal("StatusContext"),
    id: nodeId,
    context: z.string(),
    targetUrl: z.string().nullable(),
    state: z.string(),
    isRequired: z.boolean(),
  }),
]);
const prSchema = z.object({
  id: nodeId,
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
      branchProtectionRule: z
        .object({
          requiresStatusChecks: z.boolean(),
          requiredStatusCheckContexts: z.array(z.string()).nullable(),
          requiresApprovingReviews: z.boolean(),
        })
        .nullable(),
    })
    .nullable(),
  commits: z.object({
    nodes: z.array(
      z
        .object({
          commit: z.object({
            oid,
            statusCheckRollup: z
              .object({ contexts: connection(check).optional() })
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
const repoSchema = z.object({
  nameWithOwner: z.string(),
  squashMergeAllowed: z.boolean(),
  rebaseMergeAllowed: z.boolean(),
  mergeCommitAllowed: z.boolean(),
  pullRequest: prSchema.nullable(),
});
const ruleSchema = z.array(
  z.object({
    type: z.string(),
    parameters: z
      .object({
        required_status_checks: z
          .array(z.object({ context: z.string() }))
          .optional(),
        required_approving_review_count: z.number().optional(),
        require_code_owner_review: z.boolean().optional(),
        require_last_push_approval: z.boolean().optional(),
      })
      .optional(),
  }),
);
const connections = [
  "contexts",
  "comments",
  "reviews",
  "reviewThreads",
  "reviewRequests",
] as const;
type ConnectionName = (typeof connections)[number];
const query = `query($owner: String!, $repo: String!, $number: Int!, ${connections.map((name) => `$${name}: Boolean!, $${name}After: String`).join(", ")}) {
 repository(owner:$owner,name:$repo) {
  nameWithOwner squashMergeAllowed rebaseMergeAllowed mergeCommitAllowed
  pullRequest(number:$number) {
   id title state isDraft mergeable mergeStateStatus isInMergeQueue isMergeQueueEnabled autoMergeRequest { enabledAt }
   headRefOid baseRefOid headRefName baseRefName headRepository { nameWithOwner } reviewDecision
   baseRef { branchProtectionRule { requiresStatusChecks requiredStatusCheckContexts requiresApprovingReviews } }
   commits(last:1) { nodes { commit { oid statusCheckRollup { contexts(first:100,after:$contextsAfter) @include(if:$contexts) {
    pageInfo { hasNextPage endCursor } nodes { __typename
     ... on CheckRun { id name detailsUrl status conclusion isRequired(pullRequestNumber:$number) checkSuite { app { slug } } }
     ... on StatusContext { id context targetUrl state isRequired(pullRequestNumber:$number) }
    }
   } } } } }
   comments(first:100,after:$commentsAfter) @include(if:$comments) { pageInfo { hasNextPage endCursor } nodes { id databaseId updatedAt url body } }
   reviews(first:100,after:$reviewsAfter) @include(if:$reviews) { pageInfo { hasNextPage endCursor } nodes { id updatedAt url body state } }
   reviewThreads(first:100,after:$reviewThreadsAfter) @include(if:$reviewThreads) { pageInfo { hasNextPage endCursor } nodes { id isResolved root: comments(first:1) { nodes { databaseId } } comments(last:1) { nodes { id databaseId updatedAt url body } } } }
   reviewRequests(first:100,after:$reviewRequestsAfter) @include(if:$reviewRequests) { pageInfo { hasNextPage endCursor } nodes { requestedReviewer { ... on User { login } ... on Team { slug organization { login } } } } }
  }
 }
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
    id: `${item.id}:${isRun ? item.status : item.state}`,
    name: isRun ? item.name : item.context,
    state,
    required: item.isRequired,
    actions: isRun && item.checkSuite?.app?.slug === "github-actions",
    url: (isRun ? item.detailsUrl : item.targetUrl) ?? undefined,
  };
}

export class GitHub {
  constructor(private call: Call) {}

  private async api(args: string[], signal: AbortSignal): Promise<unknown> {
    return JSON.parse(
      await this.call(
        "gh",
        ["api", "--hostname", "github.com", ...args],
        signal,
      ),
    );
  }

  async discover(signal: AbortSignal): Promise<Target> {
    const { url } = z
      .object({ url: z.string() })
      .parse(
        JSON.parse(
          await this.call("gh", ["pr", "view", "--json", "url"], signal),
        ),
      );
    return parseTarget(url);
  }

  async verifyUnique(pr: Snapshot, signal: AbortSignal) {
    const headOwner = pr.headRepo.split("/")[0];
    const result = z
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
            `head=${headOwner}:${pr.headBranch}`,
          ],
          signal,
        ),
      )
      .flat();
    if (result.length !== 1 || result[0].number !== pr.target.number) {
      throw new Error(
        "The branch does not identify exactly one open PR in the selected repository. Pass its PR URL explicitly.",
      );
    }
  }

  async snapshot(target: Target, signal: AbortSignal): Promise<Snapshot> {
    const fields = [
      `owner=${target.owner}`,
      `repo=${target.repo}`,
      `number=${target.number}`,
    ];
    const next = new Map<ConnectionName, string | undefined>(
      connections.map((name) => [name, undefined]),
    );
    const checks = new Map<string, Check>();
    const comments = new Map<string, Feedback>();
    const reviewers = new Set<string>();
    let initial:
      | { repo: z.infer<typeof repoSchema>; pr: z.infer<typeof prSchema> }
      | undefined;
    while (next.size) {
      const params = connections.flatMap((name) => [
        "-F",
        `${name}=${next.has(name)}`,
        ...(next.get(name) ? ["-f", `${name}After=${next.get(name)}`] : []),
      ]);
      const result = z
        .object({ data: z.object({ repository: repoSchema.nullable() }) })
        .parse(
          await this.api(
            [
              "graphql",
              "-f",
              `query=${query}`,
              ...fields.flatMap((field) => ["-F", field]),
              ...params,
            ],
            signal,
          ),
        );
      const repo = result.data.repository;
      const pr = repo?.pullRequest;
      if (!repo || !pr) {
        throw new Error("GitHub could not find that PR or grant access to it.");
      }
      if (!initial) {
        initial = { repo, pr };
      } else if (
        pr.headRefOid !== initial.pr.headRefOid ||
        pr.baseRefOid !== initial.pr.baseRefOid ||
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
      const pages = { ...pr, contexts: commit.statusCheckRollup?.contexts };
      for (const name of next.keys()) {
        const current = pages[name]?.pageInfo;
        if (current?.hasNextPage) {
          if (!current.endCursor || next.get(name) === current.endCursor) {
            throw new Error("GitHub did not advance its result cursor.");
          }
          next.set(name, current.endCursor);
        } else {
          next.delete(name);
        }
      }
      for (const row of pages.contexts?.nodes ?? []) {
        if (row) {
          checks.set(row.id, normalizeCheck(row));
        }
      }
      const add = (
        row: z.infer<typeof comment> & { replyTo?: number },
        kind: Feedback["kind"],
        id = row.id,
        threadId?: string,
      ) => {
        comments.set(id, {
          key: id,
          version: `${id}:${row.id}:${row.updatedAt}`,
          kind,
          url: row.url,
          threadId,
          commentId: row.databaseId ?? undefined,
          replyTo: row.replyTo,
        });
      };
      for (const row of pr.comments?.nodes ?? []) {
        if (row?.body.trim()) {
          add(row, "conversation");
        }
      }
      for (const row of pr.reviews?.nodes ?? []) {
        if (
          row &&
          !["DISMISSED", "PENDING"].includes(row.state) &&
          (row.body.trim() || row.state === "CHANGES_REQUESTED")
        ) {
          add(row, "review");
        }
      }
      for (const row of pr.reviewThreads?.nodes ?? []) {
        const last = row?.comments.nodes.at(-1);
        if (row && !row.isResolved && last) {
          add(
            { ...last, replyTo: row.root.nodes[0]?.databaseId ?? undefined },
            "thread",
            row.id,
            row.id,
          );
        }
      }
      for (const row of pr.reviewRequests?.nodes ?? []) {
        const person = row?.requestedReviewer;
        if (person?.login) {
          reviewers.add(person.login);
        } else if (person?.organization && person.slug) {
          reviewers.add(`${person.organization.login}/${person.slug}`);
        } else {
          reviewers.add("unknown reviewer");
        }
      }
    }
    if (!initial) {
      throw new Error("No GitHub snapshot received.");
    }
    const { repo, pr } = initial;
    const requiredChecks = new Set<string>();
    const classic = pr.baseRef?.branchProtectionRule;
    if (classic?.requiresStatusChecks) {
      for (const name of classic.requiredStatusCheckContexts ?? []) {
        requiredChecks.add(name);
      }
    }
    let approvalRequired = Boolean(
      classic?.requiresApprovingReviews ||
      pr.reviewDecision === "REVIEW_REQUIRED",
    );
    if (pr.state === "OPEN") {
      const rules = ruleSchema.parse(
        await this.api(
          [
            `repos/${repo.nameWithOwner}/rules/branches/${encodeURIComponent(pr.baseRefName)}`,
            "--paginate",
            "--slurp",
          ],
          signal,
        ).then((result) => z.array(z.array(z.unknown())).parse(result).flat()),
      );
      for (const rule of rules) {
        if (rule.type === "required_status_checks") {
          for (const item of rule.parameters?.required_status_checks ?? []) {
            requiredChecks.add(item.context);
          }
        } else if (rule.type === "pull_request") {
          const p = rule.parameters;
          approvalRequired ||= Boolean(
            p?.required_approving_review_count ||
            p?.require_code_owner_review ||
            p?.require_last_push_approval,
          );
        }
      }
    }
    const reportedChecks = [...checks.values()];
    const needsFallback =
      pr.state === "OPEN" &&
      !requiredChecks.size &&
      !reportedChecks.some((check) => check.required);
    const workflows = needsFallback
      ? await this.workflowEvidence(
          repo.nameWithOwner,
          pr,
          reportedChecks,
          signal,
        )
      : "none";
    return {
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
      approvalRequired,
      reviewers: [...reviewers],
      requiredChecks,
      workflows,
      checks: reportedChecks,
      feedback: [...comments.values()],
      mergeMethod: repo.squashMergeAllowed
        ? "squash"
        : repo.rebaseMergeAllowed
          ? "rebase"
          : repo.mergeCommitAllowed
            ? "merge"
            : undefined,
    };
  }

  private async workflowEvidence(
    repo: string,
    pr: z.infer<typeof prSchema>,
    checks: Check[],
    signal: AbortSignal,
  ): Promise<Snapshot["workflows"]> {
    // A workflow can be queued before its checks appear in the commit rollup.
    // An empty rollup alone does not distinguish a no-CI repo from this gap.
    const headRepos = [
      ...new Set(
        [repo, pr.headRepository?.nameWithOwner].filter(
          (name): name is string => Boolean(name),
        ),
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
      for (const name of headRepos) {
        const pages = runs.parse(
          await this.api(
            [
              `repos/${name}/actions/runs`,
              "--method",
              "GET",
              "--paginate",
              "--slurp",
              "-f",
              `head_sha=${pr.headRefOid}`,
            ],
            signal,
          ),
        );
        if (
          pages.some((p) =>
            p.workflow_runs.some(
              (run) =>
                run.head_branch === pr.headRefName &&
                run.status !== "completed",
            ),
          )
        ) {
          return "pending";
        }
      }
      if (checks.some((check) => check.actions)) {
        return "settled";
      }
      // An unrelated third-party result is not evidence that Actions jobs
      // have registered. Check the workflow configuration in that case too.
      for (const name of headRepos) {
        const pages = workflows.parse(
          await this.api(
            [`repos/${name}/actions/workflows`, "--paginate", "--slurp"],
            signal,
          ),
        );
        if (
          pages.some((p) =>
            p.workflows.some((workflow) => workflow.state === "active"),
          )
        ) {
          return "unknown";
        }
      }
      return checks.length ? "settled" : "none";
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof CommandError) {
        return "unknown";
      }
      throw error;
    }
  }

  async rerun(pr: Snapshot, check: Check, signal: AbortSignal) {
    const match =
      /^https:\/\/github\.com\/([^/]+\/[^/]+)\/actions\/runs\/([1-9]\d*)\/job\/([1-9]\d*)(?:[?#].*)?$/i.exec(
        check.url ?? "",
      );
    if (
      !check.actions ||
      check.state !== "fail" ||
      !match ||
      ![`${pr.target.owner}/${pr.target.repo}`, pr.headRepo].some(
        (repo) => repo.toLowerCase() === match[1].toLowerCase(),
      )
    ) {
      throw new Error(
        "This check does not identify a rerunnable GitHub Actions job on this PR.",
      );
    }
    const path = `repos/${match[1]}/actions/jobs/${match[3]}`;
    const job = z
      .object({
        id: z.number(),
        run_id: z.number(),
        head_sha: oid,
        name: z.string(),
        status: z.string(),
        conclusion: z.string(),
      })
      .parse(await this.api([path], signal));
    if (
      `${job.id}` !== match[3] ||
      `${job.run_id}` !== match[2] ||
      job.head_sha !== pr.head ||
      job.name !== check.name ||
      job.status !== "completed" ||
      ["success", "neutral", "skipped"].includes(job.conclusion)
    ) {
      throw new Error(
        "The Actions job does not match the failed check on the watched revision.",
      );
    }
    await this.call(
      "gh",
      ["api", "--hostname", "github.com", "--method", "POST", `${path}/rerun`],
      signal,
    );
  }

  async reply(
    pr: Snapshot,
    recipient: Feedback,
    body: string,
    signal: AbortSignal,
  ): Promise<number> {
    const repo = `repos/${pr.target.owner}/${pr.target.repo}`;
    const path =
      recipient.kind === "thread" && recipient.replyTo
        ? `${repo}/pulls/${pr.target.number}/comments/${recipient.replyTo}/replies`
        : `${repo}/issues/${pr.target.number}/comments`;
    return z
      .object({ id: z.number().int().positive() })
      .parse(
        await this.api(
          [path, "--method", "POST", "-f", `body=${body}`],
          signal,
        ),
      ).id;
  }

  async resolve(pr: Snapshot, threadId: string, signal: AbortSignal) {
    if (!pr.feedback.some((item) => item.threadId === threadId)) {
      throw new Error("That review thread is not open on this PR.");
    }
    await this.api(
      [
        "graphql",
        "-f",
        "query=mutation($id:ID!){resolveReviewThread(input:{threadId:$id}){thread{isResolved}}}",
        "-f",
        `id=${nodeId.parse(threadId)}`,
      ],
      signal,
    );
  }

  async requestReview(pr: Snapshot, reviewer: string, signal: AbortSignal) {
    const match = /^([a-z\d][a-z\d-]*)(?:\/([a-z\d][a-z\d_-]*))?$/i.exec(
      reviewer,
    );
    if (
      !match ||
      (match[2] && match[1].toLowerCase() !== pr.target.owner.toLowerCase())
    ) {
      throw new Error(
        "Use a GitHub login or an owner/team on this repository.",
      );
    }
    await this.api(
      [
        `repos/${pr.target.owner}/${pr.target.repo}/pulls/${pr.target.number}/requested_reviewers`,
        "--method",
        "POST",
        "-f",
        match[2] ? `team_reviewers[]=${match[2]}` : `reviewers[]=${match[1]}`,
      ],
      signal,
    );
  }

  async merge(pr: Snapshot, signal: AbortSignal) {
    if (pr.queue === "required") {
      const queued = await this.api(
        [
          "graphql",
          "-f",
          "query=mutation($id:ID!,$head:GitObjectID!){enqueuePullRequest(input:{pullRequestId:$id,expectedHeadOid:$head}){mergeQueueEntry{id}}}",
          "-f",
          `id=${pr.id}`,
          "-f",
          `head=${sha(pr.head)}`,
        ],
        signal,
      );
      z.object({
        data: z.object({
          enqueuePullRequest: z.object({
            mergeQueueEntry: z.object({ id: nodeId }),
          }),
        }),
      }).parse(queued);
      return "queued";
    }
    if (pr.queue !== "none" || !pr.mergeMethod) {
      throw new Error("No ordinary merge operation is available.");
    }
    const result = z
      .object({ merged: z.boolean(), message: z.string() })
      .parse(
        await this.api(
          [
            `repos/${pr.target.owner}/${pr.target.repo}/pulls/${pr.target.number}/merge`,
            "--method",
            "PUT",
            "-f",
            `sha=${sha(pr.head)}`,
            "-f",
            `merge_method=${pr.mergeMethod}`,
          ],
          signal,
        ),
      );
    if (!result.merged) {
      throw new Error(compact(result.message));
    }
    return "merged";
  }
}
