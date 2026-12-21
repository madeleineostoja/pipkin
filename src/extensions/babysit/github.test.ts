import { execFile } from "node:child_process";
import { expect, it, vi } from "vitest";
import {
  BASE,
  HEAD,
  target,
  githubReply,
  commentRow,
  threadRow,
  page,
} from "./github-fixture";
import { command, GitHub } from "./github";
import { checkGates, parseTarget, readiness } from "./state";

const signal = new AbortController().signal;

function fixture() {
  const response = githubReply();
  const workflows: unknown[] = [];
  const raw = response.data.repository.pullRequest;
  const call = vi.fn(async (_file: string, args: string[]) => {
    if (args.includes("graphql")) {
      return JSON.stringify(response);
    }
    if (args.some((arg) => arg.endsWith("/actions/runs"))) {
      return JSON.stringify([{ workflow_runs: [] }]);
    }
    if (args.some((arg) => arg.endsWith("/actions/workflows"))) {
      return JSON.stringify([{ workflows }]);
    }
    throw new Error(`Unexpected call ${args.join(" ")}`);
  });
  const client = new GitHub(call);
  return {
    response,
    raw,
    call,
    rules: raw.baseRef.rules.nodes,
    workflows,
    client,
    snapshot: async () => (await client.snapshot(target, signal)).pr,
  };
}

it("polls without loading review bodies or querying REST, and pages open threads to detect edits to old replies", async () => {
  const f = fixture();
  const first = commentRow(
    "first",
    "The API retries indefinitely",
    "review-bot",
    "Bot",
  );
  const reply = commentRow("reply", "Here's the missing context");
  const latest = commentRow("latest", "Any update?");
  const thread = threadRow(first, reply);
  thread.comments.pageInfo = { hasNextPage: true, endCursor: "page-two" };
  f.raw.reviewThreads.nodes.push(thread);
  const laterPage = JSON.stringify({
    data: { node: { comments: { nodes: [latest], pageInfo: page } } },
  });
  f.call
    .mockResolvedValueOnce(JSON.stringify(f.response))
    .mockResolvedValueOnce(laterPage);
  const before = await f.client.observe(target, signal);
  // Fixtures use the same wire shape for light and full except for directives.
  expect(f.call.mock.calls[0][1]).toContain("detail=false");
  expect(f.call.mock.calls.flatMap(([, args]) => args)).not.toContain(
    "--slurp",
  );
  reply.updatedAt = "2026-12-02T12:00:00Z";
  f.call
    .mockResolvedValueOnce(JSON.stringify(f.response))
    .mockResolvedValueOnce(laterPage);
  const changed = await f.client.observe(target, signal);
  expect(changed.signature).not.toBe(before.signature);
  expect(f.call.mock.lastCall?.[1]).toContain("after=page-two");
  f.call
    .mockResolvedValueOnce(JSON.stringify(f.response))
    .mockResolvedValueOnce(laterPage);
  const full = await f.client.snapshot(target, signal);
  expect(full.signature).toBe(changed.signature);
  expect(full.pr.discussions[0]).toMatchObject({
    path: "src/retry.ts",
    line: 21,
    resolved: false,
    comments: [first, reply, latest],
  });
});

it("distinguishes required checks from optional failures and honors both required and explicitly requested reviews", async () => {
  const f = fixture();
  const checks = f.raw.commits.nodes[0].commit.statusCheckRollup.contexts.nodes;
  checks.push({
    ...checks[0],
    id: "lint",
    name: "lint",
    conclusion: "FAILURE",
  });
  expect(readiness(await f.snapshot(), true)).toContain("failing");
  f.rules.push({
    type: "REQUIRED_STATUS_CHECKS",
    parameters: { requiredStatusChecks: [{ context: "linux-tests" }] },
  });
  expect(readiness(await f.snapshot(), true)).toBeUndefined();
  f.raw.reviewRequests.nodes.push({ requestedReviewer: { login: "alice" } });
  expect(readiness(await f.snapshot(), true)).toContain("requested review");
  f.rules.push({
    type: "PULL_REQUEST",
    parameters: {
      requiredApprovingReviewCount: 0,
      requireCodeOwnerReview: false,
      requireLastPushApproval: true,
    },
  });
  expect(readiness(await f.snapshot(), true)).toContain("required approval");
  f.raw.reviewDecision = "APPROVED";
  expect(readiness(await f.snapshot(), true)).toBeUndefined();
  checks.shift();
  expect(checkGates(await f.snapshot()).missing).toEqual(["linux-tests"]);
});

it("combines non-admin classic protections with required checks from later ruleset pages", async () => {
  const f = fixture();
  f.raw.baseRef.refUpdateRule = {
    requiredStatusCheckContexts: ["linux-tests", "classic-check"],
    requiredApprovingReviewCount: 1,
    requiresCodeOwnerReviews: false,
  };
  f.rules.push({ type: "DELETION", parameters: null });
  f.raw.baseRef.rules.pageInfo = { hasNextPage: true, endCursor: "more-rules" };
  f.call.mockResolvedValueOnce(JSON.stringify(f.response));
  f.raw.baseRef.rules = {
    pageInfo: page,
    nodes: [
      {
        type: "REQUIRED_STATUS_CHECKS",
        parameters: {
          requiredStatusChecks: [
            { context: "linux-tests" },
            { context: "ruleset-check" },
          ],
        },
      },
    ],
  };
  const pr = await f.snapshot();
  expect(f.call.mock.lastCall?.[1]).toContain("rulesAfter=more-rules");
  expect(checkGates(pr).missing).toEqual(["classic-check", "ruleset-check"]);
  expect(pr.requiredChecks).toEqual([
    "classic-check",
    "linux-tests",
    "ruleset-check",
  ]);
  expect(pr.approvalRequired).toBe(true);
});

it.each(["classic protection", "ruleset"])(
  "uses the PR's review decision for conditional code-owner reviews (%s)",
  async (source) => {
    const f = fixture();
    if (source === "classic protection") {
      f.raw.baseRef.refUpdateRule = {
        requiredStatusCheckContexts: ["linux-tests"],
        requiredApprovingReviewCount: 0,
        requiresCodeOwnerReviews: true,
      };
    } else {
      f.rules.push({
        type: "PULL_REQUEST",
        parameters: {
          requiredApprovingReviewCount: 0,
          requireCodeOwnerReview: true,
          requireLastPushApproval: false,
        },
      });
    }
    expect(readiness(await f.snapshot(), true)).toBeUndefined();
    f.raw.mergeStateStatus = "BLOCKED";
    f.raw.reviewDecision = "REVIEW_REQUIRED";
    expect(readiness(await f.snapshot(), true)).toContain("required approval");
  },
);

it("refuses readiness evidence when GitHub withholds the rules connection", async () => {
  const f = fixture();
  f.call.mockResolvedValueOnce(
    JSON.stringify(f.response, (key, value) =>
      key === "rules" ? null : value,
    ),
  );
  await expect(f.snapshot()).rejects.toThrow("did not return rules");
});

it("does not call missing evidence green, or treat unrelated statuses as Actions registration", async () => {
  const f = fixture();
  const commit = f.raw.commits.nodes[0].commit;
  commit.oid = BASE;
  await expect(f.snapshot()).rejects.toThrow("current PR head");
  commit.oid = HEAD;
  commit.statusCheckRollup.contexts.nodes[0].checkSuite.app.slug = "external";
  f.workflows.push({ state: "active" });
  expect(readiness(await f.snapshot(), true)).toBe(
    "Active workflows have not reported checks for this revision",
  );
  f.workflows.length = 0;
  commit.statusCheckRollup.contexts.nodes.length = 0;
  const noChecks = await f.snapshot();
  expect(noChecks.checks).toEqual([]);
  expect(readiness(noChecks, false)).toBe("Waiting for CI");
  expect(readiness(noChecks, true)).toBeUndefined();
});

it("honors the server retry window from an unsuccessful API command", async () => {
  const call = command(
    async () => ({
      stdout: "HTTP/2.0 429 Too Many Requests\r\nRetry-After: 75\r\n\r\n{}",
      stderr: "gh: secondary rate limit",
      code: 1,
    }),
    "/fixture",
  );
  await expect(call("gh", ["api"], signal)).rejects.toMatchObject({
    retryAt: expect.any(Number),
  });
  await call("gh", ["api"], signal).catch((error: { retryAt: number }) =>
    expect(error.retryAt - Date.now()).toBeGreaterThan(74_000),
  );
});

const probe = process.env.PIPKIN_BABYSIT_READONLY_PR;
it.skipIf(!probe)(
  "reads a real PR and compares light and full evidence, reporting the GraphQL cost",
  async () => {
    const client = new GitHub(
      command(
        (file, args, options) =>
          new Promise((resolve, reject) => {
            // Like Pi, return nonzero exit codes so command() can interpret gh errors.
            execFile(file, args, options, (error, stdout, stderr) => {
              const code = error ? error.code : 0;
              if (typeof code === "number") {
                resolve({ code, stdout, stderr });
              } else {
                reject(error);
              }
            });
          }),
        process.cwd(),
      ),
    );
    const prTarget = parseTarget(probe!);
    const light = await client.observe(prTarget, signal);
    const lightCost = client.cost;
    const full = await client.snapshot(prTarget, signal);
    console.log(
      `GraphQL points: ${lightCost} light, ${client.cost} full; ${full.pr.discussions.length} discussions`,
    );
    expect(full.signature).toBe(light.signature);
    expect(full.pr.title).not.toBe("");
    expect(lightCost).toBeGreaterThan(0);
  },
);
