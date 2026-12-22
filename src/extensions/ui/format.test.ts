import type { Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { expect, it } from "vitest";
import {
  buildFooterLeftSegment,
  buildFooterLines,
  buildRightSegment,
  sanitizeStatusText,
} from "./format.js";

const theme = {
  fg: (_color: string, text: string) => text,
  bold: (text: string) => text,
} as Theme;

it("keeps the footer within terminal width, including long worktree and status text", () => {
  const left = buildFooterLeftSegment(
    "/workspace/repository",
    "feature/a-very-long-branch-name",
    theme,
  );
  const status = new Map([["build", "😀".repeat(200)]]);
  const right = "Model (high) · 50% (128k)";
  const compact = "Model (high) · 50%";

  const normal = buildFooterLines(60, left, right, compact, status, theme);
  expect(normal[0]).toContain("50% (128k)");
  expect(normal[0]).not.toContain("feature/a-very-long-branch-name");
  const narrow = buildFooterLines(12, left, right, compact, status, theme);
  for (const [lines, width] of [
    [normal, 60],
    [narrow, 12],
  ] as const) {
    expect(lines).toHaveLength(2);
    expect(lines.every((line) => visibleWidth(line) <= width)).toBe(true);
  }
});

it("distinguishes a virtual model selection from its dispatch in the footer", () => {
  const rendered = buildRightSegment(
    {
      name: "Auto",
      dispatched: {
        id: "physical",
        name: "Physical",
        provider: "test",
        thinkingLevel: "medium",
      },
    },
    "high",
    { percent: 12, contextWindow: 272000 },
    theme,
    true,
  );
  expect(rendered).toContain("Auto (high) → Physical (medium)");
});

it("strips non-SGR controls from status text without losing the message", () => {
  expect(
    sanitizeStatusText(
      "  clear\x1b[2J\n\x1b]8;;https://x\x07link\x1b]8;;\x07\x01  ",
    ),
  ).toBe("clear link");
});
