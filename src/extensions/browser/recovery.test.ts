import { describe, expect, it } from "vitest";
import { observe } from "./observe.js";
import type { BrowserOwner } from "./owner.js";

function observationOwner(
  page: () => Promise<unknown>,
  canRetryObservation = true,
): BrowserOwner {
  let active: { id: string; page: unknown } | undefined;
  return {
    page: async () => {
      const result = await page();
      active = { id: "tab-1", page: result };
      return result;
    },
    contextState: () => ({ generation: 1, stateLost: false }),
    canRetryObservation: () => canRetryObservation,
    activeTab: () => active,
    redactText: (value: string) => value,
    liveTabs: () => [],
    consumeActiveChange: () => undefined,
    stateLossNotice: () => undefined,
    withContext: (error: unknown) => error,
  } as unknown as BrowserOwner;
}

describe("Browser recovery policy", () => {
  it("does not retry an observation without proven generation loss", async () => {
    let calls = 0;
    const owner = observationOwner(async () => {
      calls += 1;
      throw new Error("Target page, context or browser has been closed");
    }, false);

    await expect(observe(owner, { mode: "text" })).rejects.toMatchObject({
      category: "page_gone",
    });
    expect(calls).toBe(1);
  });
});
