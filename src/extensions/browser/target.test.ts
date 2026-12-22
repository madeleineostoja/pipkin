import { describe, expect, it } from "vitest";
import type { Page } from "playwright-core";
import { BrowserError } from "./errors.js";
import { resolveTarget, strictWaitTarget } from "./target.js";

describe("Browser target resolution", () => {
  it("allows an absent semantic target to wait, but rejects ambiguous and stale targets", async () => {
    const count = (value: number) =>
      ({
        locator: () => ({ count: async () => value }),
        getByRole: () => ({ count: async () => value }),
      }) as unknown as Page;

    await expect(
      strictWaitTarget(count(0), { kind: "role", value: "button" }),
    ).resolves.toBeDefined();
    await expect(
      strictWaitTarget(count(2), { kind: "role", value: "button" }),
    ).rejects.toMatchObject({
      category: "target",
    } satisfies Partial<BrowserError>);
    await expect(
      strictWaitTarget(count(0), { kind: "ref", value: "e12" }),
    ).rejects.toMatchObject({
      category: "stale_ref",
      message: expect.stringContaining("observe again"),
    } satisfies Partial<BrowserError>);
  });

  it("does not allow snapshot refs to compose a selector", () => {
    expect(() =>
      resolveTarget({} as Page, { kind: "ref", value: "e12 >> text=other" }),
    ).toThrow(BrowserError);
  });
});
