import { describe, expect, it } from "vitest";
import { changedFiles } from "./context.js";

describe("Personality context", () => {
  it("counts ordinary, untracked, and renamed changed files once", () => {
    const output = [
      " M src/extensions/personality/welcome.ts",
      "?? docs/features/interface-and-personality.md",
      "R  src/old.ts",
      "src/new.ts",
      "",
    ].join("\0");

    expect(changedFiles(output)).toEqual({
      count: 3,
      areas: ["src/extensions", "docs/features", "src/old.ts"],
    });
  });
});
