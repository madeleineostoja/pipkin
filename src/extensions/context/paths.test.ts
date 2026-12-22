import { describe, it, expect } from "vitest";
import { homedir } from "node:os";
import { normalizePath, extractFilePath } from "./paths.ts";

describe("normalizePath", () => {
  it("strips a leading @ before resolving", () => {
    expect(normalizePath("@src/foo.ts", "/repo")).toBe("/repo/src/foo.ts");
  });

  it("returns null for @ followed only by whitespace", () => {
    expect(normalizePath("@   ", "/repo")).toBeNull();
  });

  it("expands ~/ to the home directory", () => {
    expect(normalizePath("~/projects/foo.ts", "/repo")).toBe(
      `${homedir()}/projects/foo.ts`,
    );
  });
});

describe("extractFilePath", () => {
  it("returns file_path when path is absent (Pi accepts both)", () => {
    expect(extractFilePath("read", { file_path: "src/foo.ts" })).toBe(
      "src/foo.ts",
    );
  });

  it("prefers path over file_path when both are present", () => {
    expect(extractFilePath("read", { path: "a.ts", file_path: "b.ts" })).toBe(
      "a.ts",
    );
  });

  it("returns null for an unknown tool", () => {
    expect(extractFilePath("bash", { command: "ls" })).toBeNull();
  });

  it("returns null when path field is not a string", () => {
    expect(extractFilePath("read", { path: 42 })).toBeNull();
  });
});
