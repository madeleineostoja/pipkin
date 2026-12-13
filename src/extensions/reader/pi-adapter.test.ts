import {
  AssistantMessageComponent,
  getMarkdownTheme,
  initTheme,
  type Theme,
} from "@earendil-works/pi-coding-agent";
import {
  Container,
  Markdown,
  ScrollView,
  TuiAltScreen,
  setCapabilityOverrides,
  stripTerminalSequences,
  visibleWidth,
  type Component,
  type Terminal,
} from "@earendil-works/pi-tui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installReader } from "./pi-adapter.js";

const clean = (lines: readonly string[]) =>
  lines.map((line) => stripTerminalSequences(line).trimEnd());
const render = (view: Component, width: number) => clean(view.render(width));
const message = (text: string, thinking?: string) => ({
  role: "assistant" as const,
  content: [
    ...(thinking ? [{ type: "thinking" as const, thinking }] : []),
    { type: "text" as const, text },
  ],
  api: "openai-responses" as const,
  provider: "openai" as const,
  model: "fixture",
  usage: {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  },
  stopReason: "stop" as const,
  timestamp: 0,
});

function transcript(width: number, ...views: Component[]) {
  let input: (data: string) => void;
  let columns = width;
  const noop = () => {};
  const terminal: Terminal = {
    start: (handle) => {
      input = handle;
    },
    stop: noop,
    drainInput: async () => {},
    write: noop,
    get columns() {
      return columns;
    },
    rows: 25,
    kittyProtocolActive: false,
    moveBy: noop,
    hideCursor: noop,
    showCursor: noop,
    clearLine: noop,
    clearFromCursor: noop,
    clearScreen: noop,
    setTitle: noop,
    setProgress: noop,
    setProgramStatus: noop,
  };
  const copied = vi.fn(async (_text: string) => true);
  const tui = new TuiAltScreen(terminal, false, undefined, {
    copyOnSelect: false,
    copySelection: copied,
  });
  const document = new Container();
  for (const view of views) {
    document.addChild(view);
  }
  const scroll = new ScrollView(document, {
    primary: true,
    scrollbar: "hidden",
  });
  tui.setLayoutRoot(scroll);
  tui.start();
  const screen = () => {
    tui.renderNow();
    return clean(tui.getScreenLines());
  };
  const select = async (from: string, through: string) => {
    tui.resetTextSelection();
    const rows = screen();
    const start = rows.findIndex((line) => line.includes(from));
    const end = rows.map((line) => line.includes(through)).lastIndexOf(true);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThanOrEqual(start);
    const startCol = visibleWidth(rows[start]!.split(from)[0]!) + 1;
    const endCol = visibleWidth(
      rows[end]!.slice(0, rows[end]!.lastIndexOf(through) + through.length),
    );
    input(`\x1b[<0;${startCol};${start + 1}M`);
    input(`\x1b[<32;${endCol};${end + 1}M`);
    input(`\x1b[<0;${endCol};${end + 1}m`);
    if (await tui.copyActiveSelectionToClipboard()) {
      return copied.mock.lastCall![0];
    }
  };
  return {
    screen,
    select,
    resize: (width: number) => {
      columns = width;
      return screen();
    },
    scrollToEnd: () => scroll.scrollToEnd(),
    dispose: () => tui.stop({ preserveScreen: true }),
  };
}

describe("Reader in Pi's transcript", () => {
  let dispose: () => void;
  const testTheme: Pick<Theme, "fg" | "style"> = {
    fg: (_color: string, text: string) => text,
    style: (text: string) => text,
  };
  const terminals: { dispose(): void }[] = [];
  const open = (width: number, ...views: Component[]) => {
    const handle = transcript(width, ...views);
    terminals.push(handle);
    return handle;
  };
  beforeEach(() => {
    initTheme("dark");
    setCapabilityOverrides({ hyperlinks: true });
    dispose = installReader(() => testTheme);
  });
  afterEach(() => {
    terminals.splice(0).forEach((terminal) => terminal.dispose());
    dispose();
    setCapabilityOverrides({});
  });

  it("limits assistant prose but not technical blocks or other surfaces", () => {
    const words = "測試 styled prose ".repeat(10).trim();
    const code = `const value = "${"w".repeat(95)}";`;
    const view = new AssistantMessageComponent(
      message(`### A heading\n\n${words}\n\n\`\`\`ts\n${code}\n\`\`\``, words),
    );
    const wide = render(view, 130);
    expect(wide).toContain(" A heading");
    expect(wide).toContain(`   ${code}`);
    expect(wide).toContain(" ts");
    expect(
      Math.max(
        ...wide.filter((line) => line.includes("測試")).map(visibleWidth),
      ),
    ).toBeGreaterThan(91); // thinking is native
    expect(
      Math.max(
        ...wide
          .slice(wide.indexOf(" A heading") + 1)
          .filter((line) => line.includes("測試"))
          .map(visibleWidth),
      ),
    ).toBeLessThanOrEqual(91);
    expect(render(view, 33).every((line) => visibleWidth(line) <= 33)).toBe(
      true,
    );
    expect(render(view, 130)).toEqual(wide);
    expect(
      render(new Markdown(words, 1, 0, getMarkdownTheme()), 130)[0]!.length,
    ).toBeGreaterThan(91);
  });

  it("keeps clickable links and visible formatting while copying only the selected prose", async () => {
    const view = new AssistantMessageComponent(
      message(
        "Read [the complete reference manual](https://example.org) now, and **keep** going.  \nThis is a hard break.\n\nA second paragraph.",
      ),
    );
    const ui = open(23, view);
    expect(await ui.select("Read", "going.")).toBe(
      "Read [the complete reference manual](https://example.org) now, and keep going.",
    );
    expect(await ui.select("complete", "manual")).toBe(
      "complete reference manual",
    );
    expect(await ui.select("and", "paragraph.")).toBe(
      "and keep going.\nThis is a hard break.\n\nA second paragraph.",
    );
  });

  it("uses fresh wrapping after streaming updates and resize, including repeated blocks", async () => {
    const repeated = "First abcdefghijklmnopqrstuvwx done.";
    const view = new AssistantMessageComponent(message(repeated));
    const ui = open(17, view);
    view.updateContent(
      message(`${repeated}\n\n${repeated}\n\nLast words`),
      true,
    );
    expect(await ui.select("First", "Last words")).toBe(
      `${repeated}\n\n${repeated}\n\nLast words`,
    );
    ui.resize(120);
    expect(await ui.select("First", "Last words")).toBe(
      `${repeated}\n\n${repeated}\n\nLast words`,
    );
  });

  it("removes code presentation while preserving literal whitespace and hard breaks", async () => {
    const code = '    echo "a   long command that wraps"\n\n  next';
    const ui = open(
      21,
      new AssistantMessageComponent(message(`\`\`\`sh\n${code}\n\`\`\``)),
    );
    expect(await ui.select(" sh", "next")).toBe(code);
  });

  it("preserves code indentation even when Pi wraps it into a blank row", async () => {
    const code = "before\n    veryLongIdentifierThatWraps\nafter";
    const ui = open(
      22,
      new AssistantMessageComponent(message(`\`\`\`ts\n${code}\n\`\`\``)),
    );
    expect(await ui.select("before", "after")).toBe(code);
    expect(await ui.select("veryLong", "after")).toBe(
      "veryLongIdentifierThatWraps\nafter",
    );
    expect(await ui.select(" ts", " ts")).toBeUndefined();
  });

  it("preserves list structure and omits quote gutters from wrapped selections", async () => {
    const view = new AssistantMessageComponent(
      message(
        "- First list item wraps here\n- Second item\n\n> A quotation wraps to another line\n> which was a hard line in the source",
      ),
    );
    const ui = open(22, view);
    expect(await ui.select("• First", "Second item")).toBe(
      "- First list item wraps here\n- Second item",
    );
    expect(await ui.select("A quotation", "source")).toBe(
      "A quotation wraps to another line\nwhich was a hard line in the source",
    );
  });

  it("leaves table cell text alone and omits the generated separator", async () => {
    const text =
      "| Name | Value |\n|---|---|\n| One | `a │ b` |\n| Two | **漢字** |";
    const view = new AssistantMessageComponent(message(text));
    const ui = open(36, view);
    const rows = ui.screen();
    expect(rows).toContain(" One    a │ b");
    expect(rows).toContain(" ────   ─────");
    expect(rows.join("\n")).not.toMatch(/[┌└┬┤]/u);
    expect(await ui.select("a │ b", "a │ b")).toBe("a │ b");
    expect(await ui.select("Name", "漢字")).toBe(
      "Name   Value\nOne    a │ b\nTwo    漢字",
    );
  });

  it("delegates selections outside Reader or spanning more than its own content", async () => {
    const words = "First line is identical and wraps.";
    const native = new Markdown(words, 1, 0, getMarkdownTheme());
    const view = new AssistantMessageComponent(message(words));
    const onlyNative = open(21, native);
    const nativeCopy = "First line is\n identical and\n wraps.";
    expect(await onlyNative.select("First", "wraps.")).toBe(nativeCopy);
    const mixed = open(21, native, view);
    expect(await mixed.select("First", "wraps.")).toBe(
      `${nativeCopy}\n\n ${nativeCopy}`,
    );
  });

  it("copies only the assistant rows at a nonzero scroll offset", async () => {
    const words = "Scroll back to 漢字 and e\u0301 to select it.";
    const native = new Markdown(
      "Filler\n\n".repeat(31) + "Other text",
      1,
      0,
      getMarkdownTheme(),
    );
    const view = new AssistantMessageComponent(message(words));
    const ui = open(27, native, view);
    ui.screen();
    ui.scrollToEnd();
    expect(await ui.select("Scroll", "it.")).toBe(words);
    expect(await ui.select("漢字", "e\u0301")).toBe("漢字 and e\u0301");
  });

  it("uses native copying if the fullscreen selection hook cannot be installed", async () => {
    dispose();
    const host = TuiAltScreen.prototype;
    const name = "getActiveSelectionText";
    const descriptor = Object.getOwnPropertyDescriptor(host, name)!;
    Object.defineProperty(host, name, { ...descriptor, writable: false });
    try {
      dispose = installReader(() => testTheme);
      const view = new AssistantMessageComponent(
        message("### Heading\n\nLong prose wraps for copying."),
      );
      const ui = open(19, view);
      expect(ui.screen()).toContain(" Heading");
      expect(await ui.select("Long", "copying.")).toBe(
        "Long prose wraps\n for copying.",
      );
    } finally {
      dispose();
      Object.defineProperty(host, name, descriptor);
    }
  });

  it("restores native rendering on disposal and can reinstall on the same view", () => {
    const view = new AssistantMessageComponent(message("### Heading"));
    expect(render(view, 130)).toContain(" Heading");
    dispose();
    dispose();
    expect(render(view, 130)).toContain(" ### Heading");
    dispose = installReader(() => testTheme);
    expect(render(view, 130)).toContain(" Heading");
  });

  it("leaves Mermaid messages native and resets layout when a streamed fence changes ownership", () => {
    const body =
      "Use ~~~mermaid to start a diagram. " +
      "Wide prose across many cells. ".repeat(5).trim();
    const withDiagram = `${body}\n\n\`\`\`\u00a0mermaid\nflowchart LR\nA --> B\n\`\`\``;
    const view = new AssistantMessageComponent(message(body));
    expect(render(view, 220)).not.toContain(` ${body}`);
    view.updateContent(message(withDiagram), true);
    expect(render(view, 220)).toContain(` ${body}`);
    view.updateContent(message(body));
    expect(render(view, 220)).not.toContain(` ${body}`);
  });
});
