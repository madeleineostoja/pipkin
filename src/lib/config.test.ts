import { describe, expect, it } from "vitest";
import {
  getConfigPath,
  getProjectConfigPath,
  MAX_CONFIG_BYTES,
  MAX_SANDBOX_WRITABLE_ENTRIES,
  MAX_SANDBOX_WRITABLE_LENGTH,
  SandboxConfigSchema,
  parsePipkinConfig,
  parseProjectPipkinConfig,
} from "./config.ts";

describe("Pipkin config", () => {
  it("keeps valid settings alongside unsupported keys", () => {
    const snapshot = parsePipkinConfig(
      JSON.stringify({
        nickname: "Mads",
        unsupported: { enabled: false },
      }),
    );
    expect(snapshot.config.nickname).toBe("Mads");
    expect(snapshot.config).not.toHaveProperty("unsupported");
    expect(snapshot.issues).toContainEqual(
      expect.objectContaining({ path: "unsupported" }),
    );
  });

  it("normalizes nicknames and rejects empty, control, and oversized values", () => {
    const snapshot = parsePipkinConfig(
      JSON.stringify({ nickname: "  Mads   Ostoja  " }),
    );
    expect(snapshot.config.nickname).toBe("Mads Ostoja");
    expect(Object.isFrozen(snapshot.config)).toBe(true);
    for (const nickname of ["   ", "Mads\n", "x".repeat(41)]) {
      const invalid = parsePipkinConfig(JSON.stringify({ nickname }));
      expect(invalid.config.nickname).toBeUndefined();
      expect(invalid.issues).toContainEqual(
        expect.objectContaining({ path: "nickname" }),
      );
    }
  });

  it("reports malformed and oversized input with immutable snapshots", () => {
    const snapshot = parsePipkinConfig("{ nope");
    expect(snapshot.issues[0]?.message).toContain("malformed JSON");
    expect(snapshot.issues[0]?.scope).toBe("global");
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(
      parsePipkinConfig(" ".repeat(MAX_CONFIG_BYTES + 1)).issues[0]?.message,
    ).toContain("byte limit");
  });

  it("recovers valid writable entries and bounds lists in both scopes", () => {
    expect(SandboxConfigSchema.safeParse({ extra: true }).success).toBe(false);
    for (const parse of [parsePipkinConfig, parseProjectPipkinConfig]) {
      const invalid = parse(
        JSON.stringify({
          sandbox: {
            writable: ["build", 1, "x".repeat(MAX_SANDBOX_WRITABLE_LENGTH + 1)],
          },
        }),
      );
      expect(invalid.config.sandbox?.writable).toEqual(["build"]);
      expect(invalid.issues.map((issue) => issue.path)).toEqual(
        expect.arrayContaining(["sandbox.writable.1", "sandbox.writable.2"]),
      );
      const writable = Array.from(
        { length: MAX_SANDBOX_WRITABLE_ENTRIES + 1 },
        (_, index) => `generated-${index}`,
      );
      const bounded = parse(JSON.stringify({ sandbox: { writable } }));
      expect(bounded.config.sandbox?.writable).toEqual(
        writable.slice(0, MAX_SANDBOX_WRITABLE_ENTRIES),
      );
      expect(bounded.issues).toContainEqual(
        expect.objectContaining({
          path: `sandbox.writable.${MAX_SANDBOX_WRITABLE_ENTRIES}`,
        }),
      );
    }
  });

  it("uses scoped paths and rejects global-only project fields", () => {
    expect(getConfigPath("/agent")).toBe("/agent/pipkin/config.json");
    expect(getProjectConfigPath("/checkout")).toBe(
      "/checkout/.pi/pipkin/config.json",
    );
    const project = parseProjectPipkinConfig(
      JSON.stringify({ nickname: "no", sandbox: { writable: ["build"] } }),
    );
    expect(project.config.sandbox.writable).toEqual(["build"]);
    expect(project.issues).toContainEqual(
      expect.objectContaining({ path: "nickname", scope: "project" }),
    );
  });
});
