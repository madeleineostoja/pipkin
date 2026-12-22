import { expect, inject, it } from "vitest";
import { historyCases, retrieve, seed } from "./history";
import { save } from "./suite";
import { isolated } from "./workspace";

const { repetitions } = inject("evalOptions");
for (const scenario of historyCases) {
  for (let n = 1; n <= repetitions; n++) {
    const id = scenario.id + "-" + n + "-retrieval";
    it(id, async () => {
      const metrics = await isolated(scenario.files, async (w) => {
        seed(w);
        return retrieve(w, scenario);
      });
      save(id, metrics);
      if (scenario.id === "exact") {
        expect(metrics.available.length).toBeGreaterThan(0);
      }
    });
  }
}
