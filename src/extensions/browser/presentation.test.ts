import { expect, it } from "vitest";
import { actionSummary } from "./presentation.js";

it("omits credentials and query data when describing a URL wait", () => {
  for (const [value, expected] of [
    [
      "https://user:password@example.test/ready?token=secret",
      "https://example.test/ready",
    ],
    ["//user:password@example.test/ready?token=secret", "//example.test/ready"],
    ["/ready?token=secret#fragment", "/ready"],
    ["https://user:password@", "[invalid URL]"],
  ]) {
    expect(
      actionSummary({ action: "wait", condition: { kind: "url", value } }),
    ).toBe(`url:${expected}`);
  }
});
