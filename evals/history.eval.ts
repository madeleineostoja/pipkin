import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { expect, it } from "vitest";
import { authPath } from "./workspace";
import { gradeAnswer, settings } from "./agent";
import { suite, save } from "./suite";
import { historyCases } from "./history";
suite("history", historyCases);
if (process.env.EVAL_RETRIEVAL_ONLY !== "1") {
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
}
