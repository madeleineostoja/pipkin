import { expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { allowed, browserUnavailable } from "./agent";
import { isolated } from "./workspace";

it("limits file, command, registry and network access to the current fixture", async () => {
  const files = { "policy.ts": "export const active=true;" };
  await isolated(files, async (w) => {
    const url = "http://127.0.0.1:43210/";
    const can = (id: string, name: string, args: Record<string, string>) =>
      allowed(
        { id, files, commands: ["node verify.cjs"], prompt: "", rubric: "" },
        w,
        name,
        args,
        { url },
      );
    expect(can("prepare", "edit", { path: "src/retry.ts" })).toBe(true);
    expect(can("prepare", "write", { path: "../agent/auth.json" })).toBe(false);
    expect(can("changed", "bash", { command: "gh pr comment 42" })).toBe(false);
    expect(can("consumers", "lsp_status", {})).toBe(true);
    expect(
      can("consumers", "lsp_workspace_symbols", { query: "Delivery" }),
    ).toBe(true);
    expect(
      can("consumers", "lsp_workspace_symbols", { file: "../other.ts" }),
    ).toBe(false);
    expect(can("review", "read", { path: "policy.ts" })).toBe(true);
    expect(can("review", "read", { path: "../agent/auth.json" })).toBe(false);
    expect(can("review", "papercut_record", {})).toBe(false);
    expect(can("review", "bash", { command: "node verify.cjs" })).toBe(false);
    expect(
      can("verification", "process_start", {
        command: "node verify.cjs && echo extra",
      }),
    ).toBe(false);
    expect(
      can("checkout", "headless_browser_open_tab", { url: url + "other" }),
    ).toBe(false);
    expect(can("checkout", "headless_browser_navigate", { url })).toBe(true);
    expect(can("checkout", "web_fetch", { url })).toBe(false);
  });
});

it("does not pass host credentials to child processes and restores the caller on failure", async () => {
  process.env.EVAL_TEST_SECRET = "canary";
  try {
    await expect(
      isolated({}, async ({ cwd }) => {
        const output = execFileSync(
          process.execPath,
          ["-p", "process.env.EVAL_TEST_SECRET ?? 'absent'"],
          { cwd, encoding: "utf8" },
        );
        expect(output.trim()).toBe("absent");
        throw new Error("cancelled");
      }),
    ).rejects.toThrow("cancelled");
    expect(process.env.EVAL_TEST_SECRET).toBe("canary");
  } finally {
    delete process.env.EVAL_TEST_SECRET;
  }
});

it("separates browser setup failure from a missed target", () => {
  expect(
    browserUnavailable({ ok: false, error: { code: "installation" } }),
  ).toBe(true);
  expect(browserUnavailable({ ok: false, error: { code: "target" } })).toBe(
    false,
  );
});
