import { parseTarget } from "./state";

export const target = parseTarget("https://github.com/acme/widgets/pull/42");
export const HEAD = "b".repeat(40);
export const BASE = "a".repeat(40);
export const githubReply = () => ({
  data: {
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
        autoMergeRequest: null,
        reviewDecision: null as string | null,
        baseRef: { branchProtectionRule: null },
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
          nodes: [],
          pageInfo: { hasNextPage: false, endCursor: null },
        },
        reviews: {
          nodes: [],
          pageInfo: { hasNextPage: false, endCursor: null },
        },
        reviewThreads: {
          nodes: [],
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
