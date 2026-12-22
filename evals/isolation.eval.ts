import { expect, it } from "vitest";
import { allowed } from "./agent";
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
