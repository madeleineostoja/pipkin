import { createHarness, describeEval } from "vitest-evals";
import { expect, inject } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { VERSION } from "@earendil-works/pi-coding-agent";
import { execFileSync } from "node:child_process";
import { runAgent, settings, type Activity } from "./agent";
import { isolated, type Scenario } from "./workspace";
import { archive } from "./evidence";
import { seed } from "./history";

const { directory, repetitions } = inject("evalOptions");
console.info("Eval reports:", directory);
const revision = execFileSync("git", ["rev-parse", "HEAD"], {
  encoding: "utf8",
}).trim();
const dirty = !!execFileSync("git", ["status", "--porcelain"], {
  encoding: "utf8",
}).trim();
export function save(id: string, report: object) {
  mkdirSync(directory, { recursive: true });
  const path = resolve(directory, id + ".json");
  writeFileSync(
    path,
    JSON.stringify({ revision, dirty, pi: VERSION, ...report }, null, 2) + "\n",
    { mode: 0o600 },
  );
}
const harness = createHarness<Scenario & { runId: string }, string>({
  name: "pipkin",
  async run({ input, signal }) {
    const activity: Activity[] = [];
    const start = performance.now();
    const observations: Record<string, unknown> = {};
    const metadata = {
      id: input.id,
      settings,
      repetitions,
      prompt: input.prompt,
      rubric: input.rubric,
      activity,
    };
    try {
      const result = await isolated(input.files, async (w) => {
        if (input.id === "archive") {
          await archive(w);
        }
        if ("query" in input || input.id === "reconsider") {
          seed(w);
        }
        return runAgent(
          input,
          w,
          signal ?? new AbortController().signal,
          activity,
          observations,
        );
      });
      const outcome = result.checks.errors.length
        ? "fail"
        : result.grade.outcome;
      save(input.runId, {
        ...metadata,
        ...observations,
        outcome,
        ...result,
        totalMs: performance.now() - start,
      });
      return {
        events: [
          { type: "message", role: "user", content: result.prompt },
          { type: "message", role: "assistant", content: result.answer },
        ],
        output: result.checks.errors.length
          ? result.checks.errors.join("; ")
          : result.grade.outcome,
      };
    } catch (error) {
      save(input.runId, {
        ...metadata,
        ...observations,
        outcome: "blocked",
        blocked: String(error),
        totalMs: performance.now() - start,
      });
      throw error;
    }
  },
});
export function suite(name: string, cases: Scenario[]) {
  describeEval(name, { harness }, (it) => {
    for (const scenario of cases) {
      for (let n = 1; n <= repetitions; n++) {
        const id = scenario.id + "-" + n;
        it(id, async ({ run }) => {
          const result = await run({ ...scenario, runId: id });
          expect(result.output).toBe("pass");
        });
      }
    }
  });
}
