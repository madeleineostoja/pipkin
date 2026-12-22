import { describe, expect, it } from "vitest";
import { BrowserError, browserError, failureResult } from "./errors.js";

describe("Browser error precedence", () => {
  it("classifies a launch closure before generic page loss", () => {
    expect(
      browserError(
        new Error(
          "browserType.launch: Target page, context or browser has been closed",
        ),
      ),
    ).toMatchObject({
      category: "launch",
    });
  });

  it("preserves category, cause, recovery, and state loss for native failures", () => {
    const result = failureResult(
      new BrowserError("browser_disconnected", "Browser disconnected.", {
        cause: "closed transport",
        recovery: "Observe again.",
        stateLost: true,
      }),
    );
    expect(result).toMatchObject({
      content: [
        {
          type: "text",
          text: expect.stringContaining("browser_disconnected"),
        },
      ],
      details: {
        category: "browser_disconnected",
        cause: "closed transport",
        recovery: expect.stringContaining("Observe again."),
        stateLost: true,
      },
      isError: true,
      structuredContent: {
        ok: false,
        error: { code: "browser_disconnected" },
        stateLost: true,
      },
    });
    expect(JSON.stringify(result.content)).toContain(
      "prior tabs, refs, and diagnostics were lost",
    );
  });
});
