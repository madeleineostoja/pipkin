import { describe, it, expect } from "vitest";
import { sanitizeTitle } from "./title.js";

describe("sanitizeTitle", () => {
  it("normalizes model output into a single title", () => {
    expect(sanitizeTitle('Title: "hello   world."\nsecond line')).toBe(
      "hello world",
    );
    expect(sanitizeTitle("\u201chello world\u201d")).toBe("hello world");
    expect(sanitizeTitle("`hello world`")).toBe("hello world");
  });

  it("rejects empty or boilerplate titles", () => {
    expect(sanitizeTitle("")).toBeNull();
    expect(sanitizeTitle("   \n   ")).toBeNull();
    expect(sanitizeTitle("Session Name:")).toBeNull();
    expect(sanitizeTitle("Session title")).toBeNull();
  });
});
