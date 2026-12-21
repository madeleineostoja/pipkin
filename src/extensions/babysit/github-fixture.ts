import { parseTarget } from "./state";

export const target = parseTarget("https://github.com/acme/widgets/pull/42");
export const HEAD = "b".repeat(40);
export const BASE = "a".repeat(40);
export const NEXT = "d".repeat(40);
export const page: { hasNextPage: boolean; endCursor: string | null } = {
  hasNextPage: false,
  endCursor: null,
};
export const commentRow = (
  id: string,
  body: string,
  login = "alice",
  kind = "User",
) => ({
  id,
  url: `${target.url}#${id}`,
  createdAt: "2026-12-01T00:00:00Z",
  updatedAt: "2026-12-01T00:00:00Z",
  author: { login, __typename: kind },
  body,
});
export const threadRow = (...comments: ReturnType<typeof commentRow>[]) => ({
  id: "THREAD_1",
  isResolved: false,
  isOutdated: false,
  path: "src/retry.ts",
  line: 21,
  originalLine: 20,
  comments: { nodes: comments, pageInfo: page },
});
export const githubReply = () => ({
  data: {
    rateLimit: { cost: 31, remaining: 5000, resetAt: "2026-12-01T01:00:00Z" },
    repository: {
      nameWithOwner: "acme/widgets",
      squashMergeAllowed: true,
      rebaseMergeAllowed: false,
      mergeCommitAllowed: true,
      pullRequest: {
        id: "PR_42",
        title: "Fix reconnect after sleep",
        state: "OPEN",
        headRefOid: HEAD,
        baseRefOid: BASE,
        headRefName: "fix/reconnect",
        headRepository: { nameWithOwner: "acme/widgets" },
        baseRefName: "main",
        isDraft: false,
        mergeable: "MERGEABLE",
        mergeStateStatus: "CLEAN",
        isInMergeQueue: false,
        isMergeQueueEnabled: false,
        autoMergeRequest: null as null | { enabledAt: string },
        reviewDecision: null as string | null,
        baseRef: {
          refUpdateRule: null as {
            requiredStatusCheckContexts: string[] | null;
            requiredApprovingReviewCount: number | null;
            requiresCodeOwnerReviews: boolean;
          } | null,
          rules: { nodes: [] as unknown[], pageInfo: { ...page } },
        },
        commits: {
          nodes: [
            {
              commit: {
                oid: HEAD,
                statusCheckRollup: {
                  contexts: {
                    nodes: [
                      {
                        __typename: "CheckRun",
                        id: "CHECK_1",
                        name: "linux-tests",
                        detailsUrl:
                          "https://github.com/acme/widgets/actions/runs/21/job/45",
                        status: "COMPLETED",
                        conclusion: "SUCCESS",
                        isRequired: false,
                        checkSuite: { app: { slug: "github-actions" } },
                      },
                    ],
                    pageInfo: { hasNextPage: false, endCursor: null },
                  },
                },
              },
            },
          ],
        },
        comments: {
          nodes: [] as ReturnType<typeof commentRow>[],
          pageInfo: { hasNextPage: false, endCursor: null },
        },
        reviews: {
          nodes: [] as (ReturnType<typeof commentRow> & { state: string })[],
          pageInfo: { hasNextPage: false, endCursor: null },
        },
        reviewThreads: {
          nodes: [] as ReturnType<typeof threadRow>[],
          pageInfo: { hasNextPage: false, endCursor: null },
        },
        reviewRequests: {
          nodes: [] as { requestedReviewer: { login: string } }[],
          pageInfo: { hasNextPage: false, endCursor: null },
        },
      },
    },
  },
});
