import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { describe, expect, it, vi } from "vitest";
import { command, GitHub } from "./github";
import { checkGates, parseTarget, readiness } from "./state";

import { BASE, HEAD, target, githubReply } from "./github-fixture";

const abort = new AbortController().signal;
const criteria = { ciSettled: true, feedbackPending: false };

function fixture() {
  const response = githubReply();
  const rules: unknown[] = [];
  const call = vi.fn(async (_: string, args: string[]) => {
    if (args.includes("graphql")) {
      return JSON.stringify(response);
    }
    if (args.some((arg) => arg.includes("/rules/branches/"))) {
      return JSON.stringify([rules]);
    }
    if (args.some((arg) => arg.endsWith("/actions/runs"))) {
      return JSON.stringify([{ workflow_runs: [] }]);
    }
    if (args.some((arg) => arg.endsWith("/actions/workflows"))) {
      return JSON.stringify([{ workflows: [] }]);
    }
    throw new Error(`Unexpected call ${args.join(" ")}`);
  });
  return {
    client: new GitHub(call),
    response,
    raw: response.data.repository.pullRequest,
    rules,
    call,
  };
}

describe("GitHub merge readiness", () => {
  it("uses passing reported checks without demanding a review when there is no rule or request", async () => {
    const { client } = fixture();
    const pr = await client.snapshot(target, abort);
    expect(readiness(pr, criteria)).toBeUndefined();
    expect(
      readiness({ ...pr, checks: [] }, { ...criteria, ciSettled: false }),
    ).toBe("Waiting for CI");
    expect(readiness({ ...pr, checks: [] }, criteria)).toBeUndefined();
  });

  it("honors required checks separately from requested review and doesn't gate on optional red CI", async () => {
    const { client, rules, raw } = fixture();
    const reported =
      raw.commits.nodes[0].commit.statusCheckRollup.contexts.nodes;
    reported.push({
      ...reported[0],
      id: "CHECK_2",
      name: "lint",
      conclusion: "FAILURE",
    });
    expect(readiness(await client.snapshot(target, abort), criteria)).toBe(
      "Failing checks need a fix",
    );
    rules.push({
      type: "required_status_checks",
      parameters: { required_status_checks: [{ context: "linux-tests" }] },
    });
    expect(
      readiness(await client.snapshot(target, abort), criteria),
    ).toBeUndefined();
    raw.reviewRequests.nodes.push({ requestedReviewer: { login: "alice" } });
    expect(readiness(await client.snapshot(target, abort), criteria)).toBe(
      "Waiting for requested review",
    );
    raw.reviewRequests.nodes.length = 0;
    rules.push({
      type: "pull_request",
      parameters: { required_approving_review_count: 1 },
    });
    expect(readiness(await client.snapshot(target, abort), criteria)).toBe(
      "Waiting for required approval",
    );
    raw.reviewDecision = "APPROVED";
    expect(
      readiness(await client.snapshot(target, abort), criteria),
    ).toBeUndefined();
    reported.shift();
    expect(checkGates(await client.snapshot(target, abort)).missing).toEqual([
      "linux-tests",
    ]);
  });

  it("rejects inconsistent or unavailable data rather than calling it no checks", async () => {
    const { client, raw, call } = fixture();
    raw.commits.nodes[0].commit.oid = BASE;
    await expect(client.snapshot(target, abort)).rejects.toThrow(
      "current PR head",
    );
    raw.commits.nodes[0].commit.oid = HEAD;
    call
      .mockResolvedValueOnce(JSON.stringify(githubReply()))
      .mockRejectedValueOnce(new Error("GitHub unavailable"));
    await expect(client.snapshot(target, abort)).rejects.toThrow(
      "GitHub unavailable",
    );
  });

  it("does not turn a missing rollup on an active workflow repo into no CI", async () => {
    const { client, raw, call } = fixture();
    raw.commits.nodes[0].commit.statusCheckRollup.contexts.nodes = [];
    call
      .mockResolvedValueOnce(JSON.stringify(githubReply()))
      .mockResolvedValueOnce("[[]]")
      .mockResolvedValueOnce(
        JSON.stringify([
          {
            workflow_runs: [{ status: "queued", head_branch: "fix/reconnect" }],
          },
        ]),
      );
    expect(readiness(await client.snapshot(target, abort), criteria)).toBe(
      "Waiting for GitHub Actions workflows",
    );
    call
      .mockResolvedValueOnce(
        JSON.stringify({
          data: {
            repository: { ...githubReply().data.repository, pullRequest: raw },
          },
        }),
      )
      .mockResolvedValueOnce("[[]]")
      .mockResolvedValueOnce(JSON.stringify([{ workflow_runs: [] }]))
      .mockResolvedValueOnce(
        JSON.stringify([{ workflows: [{ state: "active" }] }]),
      );
    expect(readiness(await client.snapshot(target, abort), criteria)).toBe(
      "Waiting for evidence that CI has registered",
    );
  });

  it("does not use an unrelated passing check as Actions registration evidence", async () => {
    const { client, response, call } = fixture();
    call
      .mockResolvedValueOnce(JSON.stringify(response))
      .mockResolvedValueOnce("[[]]")
      .mockResolvedValueOnce(JSON.stringify([{ workflow_runs: [] }]))
      .mockResolvedValueOnce(
        JSON.stringify([{ workflows: [{ state: "active" }] }]),
      );
    expect(readiness(await client.snapshot(target, abort), criteria)).toBe(
      "Waiting for evidence that CI has registered",
    );
  });

  it("binds a rerun to an Actions job for this failed check and revision", async () => {
    const { client, call } = fixture();
    const pr = await client.snapshot(target, abort);
    const check = { ...pr.checks[0], state: "fail" as const };
    await expect(client.rerun(pr, check, abort)).rejects.toThrow(
      "does not identify",
    );
    const job = {
      id: 45,
      run_id: 21,
      name: check.name,
      head_sha: BASE,
      status: "completed",
      conclusion: "failure",
    };
    call.mockResolvedValueOnce(JSON.stringify(job));
    await expect(
      client.rerun(pr, { ...check, actions: true }, abort),
    ).rejects.toThrow("does not match");
    expect(call.mock.calls.flatMap(([, args]) => args)).not.toContain("POST");
    call
      .mockResolvedValueOnce(JSON.stringify({ ...job, head_sha: HEAD }))
      .mockResolvedValueOnce("");
    await client.rerun(pr, { ...check, actions: true }, abort);
    expect(call.mock.lastCall?.[1]).toEqual(
      expect.arrayContaining([
        "POST",
        "repos/acme/widgets/actions/jobs/45/rerun",
      ]),
    );
  });

  it("guards merging and queuing with the approved SHA, without enabling auto-merge", async () => {
    const { client, call } = fixture();
    const pr = await client.snapshot(target, abort);
    call.mockResolvedValueOnce(JSON.stringify({ merged: true, message: "ok" }));
    expect(await client.merge(pr, abort)).toBe("merged");
    expect(call.mock.lastCall?.[1]).toEqual(
      expect.arrayContaining(["PUT", `sha=${HEAD}`, "merge_method=squash"]),
    );
    call.mockResolvedValueOnce(
      JSON.stringify({
        data: { enqueuePullRequest: { mergeQueueEntry: { id: "MQ_1" } } },
      }),
    );
    expect(await client.merge({ ...pr, queue: "required" }, abort)).toBe(
      "queued",
    );
    expect(call.mock.lastCall?.[1]).toEqual(
      expect.arrayContaining([
        expect.stringContaining("expectedHeadOid:$head"),
        `head=${HEAD}`,
      ]),
    );
  });
});

const probe = process.env.PIPKIN_BABYSIT_READONLY_PR;
it.skipIf(!probe)(
  "reads a real PR using the authenticated GitHub GraphQL and branch rules APIs",
  async () => {
    const run = promisify(execFile);
    const gh = new GitHub(
      command(
        async (file, args, options) => ({
          ...(await run(file, args, {
            cwd: options.cwd,
            signal: options.signal,
            timeout: options.timeout,
            maxBuffer: options.maxBuffer,
          })),
          code: 0,
        }),
        process.cwd(),
      ),
    );
    const pr = await gh.snapshot(parseTarget(probe!), abort);
    expect(pr.head).toMatch(/^[0-9a-f]{40}$/);
    expect(pr.title).not.toBe("");
  },
);
