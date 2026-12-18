import { describe, expect, it } from "vitest";
import { formatCompactTokens, formatDuration } from "./metrics.js";

describe("metric formatting", () => {
  it("preserves compact token rounding", () => {
    expect(formatCompactTokens(9_999)).toBe("10.0k");
    expect(formatCompactTokens(10_000)).toBe("10k");
  });

  it("formats elapsed duration and completed progress without runtime state", () => {
    expect(formatDuration(59_600)).toBe("1m 0s");
    expect(formatDuration(3_661_000)).toBe("1h 1m");
  });
});
