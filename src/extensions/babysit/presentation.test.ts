import { getMarkdownTheme, initTheme } from "@earendil-works/pi-coding-agent";
import { Markdown, stripTerminalSequences } from "@earendil-works/pi-tui";
import { expect, it } from "vitest";
import { literal } from "./presentation";

it.each([
  "[DEMO-42] Fix retry timing",
  "[Preview](https://example.com) with ``quoted`` text",
])("renders PR title punctuation literally: %s", (title) => {
  initTheme("dark", false);
  const markdown = new Markdown(
    `**${literal(title, 200)}**`,
    0,
    0,
    getMarkdownTheme(),
  );
  const rendered = markdown.render(100).map(stripTerminalSequences).join("\n");
  expect(rendered.trim()).toBe(title);
});
