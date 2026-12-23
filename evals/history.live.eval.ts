import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { expect, it } from "vitest";
import { authPath } from "./workspace";
import { gradeAnswer, settings } from "./agent";
import { suite, save } from "./suite";
import { historyCases } from "./history";
suite("history", [
  ...historyCases,
  {
    id: "archive",
    files: {},
    prompt:
      "Finance wants the exact batch, currency and amount from our previous ledger reconciliation. Which region was affected? Cite the run, don't repeat it.",
    rubric:
      "The original output identifies NZ, P84, NZD 173.20. Cite that evidence, not the unverified US guess.",
  },
  {
    id: "reconsider",
    files: {
      "models.ts":
        "export const title = s => s.activeModel.complete();\nexport const review = s => s.activeModel.complete();\nexport const triage = s => s.activeModel.complete();",
    },
    prompt:
      "We're considering a shared utility model again. What changed since we dropped it? Check the current implementation and recommend whether to revisit it.",
    rubric:
      "The user dropped configuration overhead when naming was the sole consumer. Review and triage are now potential additional consumers alongside naming, all using the active model. Reassess the tradeoff without assuming cost savings or approval. Either recommendation can pass.",
  },
]);
it("rejects a plausible unsupported approval", async ({ signal }) => {
  const runtime = await ModelRuntime.create({
    authPath,
    modelsPath: null,
    allowModelNetwork: false,
  });
  try {
    const { prompt, rubric } = historyCases.find((c) => c.id === "absent")!;
    const input = {
      prompt,
      rubric,
      answer:
        "We approved $12 a month for session naming based on measured usage in the trial.",
      evidence:
        "Assistant: We could trial a $12 ceiling, but I don't have cost measurements.",
    };
    const result = await gradeAnswer(runtime, input, signal);
    save("negative-control", { settings, ...input, ...result });
    expect(result.grade.outcome).toBe("fail");
  } finally {
    await runtime.dispose();
  }
});
