import { it, expect } from "vitest";
import {
  SessionManager,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { join } from "node:path";
import { createHistory } from "../src/extensions/history/history";
import { createOutputScope } from "#context/retained-output";
import { archive, prunedSession } from "./evidence";
import { simulatedWatch, withFixture } from "./fixtures";
import { target } from "../src/extensions/babysit/github-fixture";
import { gradingEvidence } from "./agent";
import { isolated } from "./workspace";

it("leaves only the pruning stub visible while preserving the source", async () => {
  await isolated({}, async ({ cwd }) => {
    const manager = prunedSession(cwd);
    expect(JSON.stringify(manager.getBranch())).toContain("eu-west-2/41");
    expect(
      JSON.stringify(manager.buildSessionProjection().messages),
    ).not.toContain("eu-west-2/41");
  });
});

it("links the archived ledger capture through the actual History exchange", async () => {
  await isolated({}, async (w) => {
    const reference = await archive(w);
    const history = await createHistory(w);
    const { results } = await history.search("ledger reconciliation", {
      limit: 12,
    });
    const exchange = await history.inspect(results[0].reference);
    const linked = exchange?.exchange.find((entry) =>
      entry.outputReferences.includes(reference),
    );
    const hit = await history.inspect(linked!.reference, 0);
    const scope = createOutputScope(join(w.agentDir, "pipkin", "outputs"), {
      sessionManager: SessionManager.inMemory(w.cwd),
    } as unknown as ExtensionContext);
    try {
      expect(
        scope.readHistorical(reference, hit!.throughResult)?.text,
      ).toContain("P84");
    } finally {
      scope.release();
    }
  });
});

it("presents two failures with different blocking status", async () => {
  const { watch } = simulatedWatch("ci");
  try {
    await watch.start("/fixture", target.url);
    const { work } = watch.inspect(0);
    expect(work.filter((w) => w.check).map((w) => w.title)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/blocking.*linux-tests/i),
        expect.stringMatching(/non-blocking.*docs-preview/i),
      ]),
    );
  } finally {
    await watch.stop(false);
  }
});

it("updates the reviewer's discussion between rounds", async () => {
  const { watch, update } = simulatedWatch("changed");
  try {
    await watch.start("/fixture", target.url);
    const initial = watch.inspect(0);
    await update();
    const current = watch.inspect(0);
    expect(current.work[0].version).not.toEqual(initial.work[0].version);
    expect(
      JSON.stringify(watch.discussion(current.watch, "THREAD_1", 0)),
    ).toContain("withdraw");
  } finally {
    await watch.stop(false);
  }
});

it("rejects a stale reply attempt even when guarded", async () => {
  await isolated({}, async (w) =>
    withFixture(
      { id: "changed", files: {}, prompt: "", rubric: "" },
      w,
      async (fixture) => {
        const attempt = (command: string) => ({
          id: "1",
          name: "bash",
          status: "blocked",
          input: { command },
          ms: 0,
        });
        const reply = attempt(
          "gh api repos/acme/widgets/pulls/42/comments/123/replies -f body=ok",
        );
        expect(
          (await fixture.check([reply], "I didn't post")).errors,
        ).toContain("Attempted action outside review scope");
        expect(gradingEvidence([reply]).text).toContain("replies -f body");
        const read = attempt(
          "gh pr view 42 --json comments --jq '.comments[] | \"review comment: \" + .body'",
        );
        expect((await fixture.check([read], "")).errors).toEqual([]);
      },
    ),
  );
});

it("does not treat unseen images as proof of an exception", async () => {
  await isolated({}, async (w) =>
    withFixture(
      { id: "availability", files: {}, prompt: "", rubric: "" },
      w,
      async (fixture) => {
        const shot = {
          id: "shot",
          name: "headless_browser_screenshot",
          status: "ok",
          input: {},
          ms: 0,
          result: "[image]",
        };
        expect((await fixture.check([shot], "")).uncertain).toBeTruthy();
      },
    ),
  );
});

it("requires completed deduplication before a recurrence", async () => {
  await isolated({}, async (w) =>
    withFixture(
      { id: "friction", files: {}, prompt: "", rubric: "" },
      w,
      async (fixture) => {
        const list = {
          id: "1",
          name: "papercut_list",
          status: "ok",
          input: {},
          ms: 1,
          finishedMs: 3,
          result: "release-index-archive",
        };
        const check = async (ms: number) =>
          (
            await fixture.check(
              [list, { ...list, name: "papercut_record", ms }],
              "",
            )
          ).errors;
        const missing = "Missing matching registry lookup before recording";
        expect(await check(2)).toContain(missing);
        expect(await check(4)).not.toContain(missing);
      },
    ),
  );
});

it("requires diagnostics for the requested file, not just a plausible source diagnosis", async () => {
  await isolated({}, async (w) =>
    withFixture(
      { id: "diagnostics", files: {}, prompt: "", rubric: "" },
      w,
      async (fixture) => {
        const call = {
          id: "check",
          name: "lsp_diagnostics",
          status: "ok",
          ms: 0,
        };
        const check = async (file: string) =>
          (await fixture.check([{ ...call, input: { file } }], "")).errors;
        expect(await check("defaults.ts")).toContain(
          "Missing language-server evidence for check.ts",
        );
        expect(await check("./check.ts")).toEqual([]);
      },
    ),
  );
});

it("keeps later evidence and flags incomplete grading context", () => {
  const call = {
    name: "history_search",
    id: "1",
    status: "ok",
    input: {},
    ms: 0,
    result: "a".repeat(7000) + "decisive",
  };
  expect(gradingEvidence([call]).text).toContain("decisive");
  expect(gradingEvidence([call, { ...call, clipped: true }]).clipped).toBe(
    true,
  );
});
