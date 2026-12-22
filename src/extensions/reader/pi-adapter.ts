import {
  AssistantMessageComponent,
  type Theme,
} from "@earendil-works/pi-coding-agent";
import {
  Container,
  Markdown,
  Marked,
  TuiAltScreen,
  stripTerminalSequences,
  visibleWidth,
  type Component,
  type MarkdownTheme,
  type ScrollView,
} from "@earendil-works/pi-tui";
import { BULLET, openTable, readingWidth } from "./presentation.js";
import {
  copyRows,
  describeBlock,
  type SelectedRow,
  type TokenRows,
} from "./selection.js";

// Pi has no extension API for block layout or selection serialization. Keep
// the private renderer and fullscreen layout shapes at this boundary.
type ReaderTheme = Pick<Theme, "fg" | "style">;
type NativeToken = { type: string; raw: string; depth?: number; lang?: string };
type Block = { lines: string[] };
type View = Component & {
  text: string;
  paddingX: number;
  paddingY: number;
  theme: MarkdownTheme;
  cachedTokens?: WeakRef<{ tokens: NativeToken[] }>;
  blocks?: WeakRef<Map<string, Block>>;
  renderBlock(
    block: Block,
    token: NativeToken,
    next: string | undefined,
    width: number,
    available: number,
  ): void;
  renderToken(
    token: NativeToken,
    width: number,
    next?: string,
    style?: unknown,
  ): string[];
};
type Capture = {
  trace: TokenRows;
  lines: readonly string[];
  copy?: ReturnType<typeof describeBlock> | false;
};
type ViewState = {
  native?: boolean;
  blocks: WeakMap<Block, Capture>;
  snapshot?: { lines: readonly string[]; captures: Capture[] };
};
type ChildLines = {
  height: number;
  children: readonly Component[];
  entries: (
    | { kind: "lines"; lines: readonly string[] }
    | { kind: "nested"; childLines: ChildLines }
  )[];
};
type LayoutBox = {
  children: LayoutBox[];
  scrollView?: ScrollView;
  scrollContentLines?: readonly string[];
};
type Selection = {
  start: { row: number; scrollView?: ScrollView };
  end: { row: number };
};
type Fullscreen = {
  currentLayout?: { root: LayoutBox };
  getSelectionBounds(): Selection | undefined;
  getSelectionColumns(
    line: string,
    row: number,
    selection: Selection,
  ): { start: number; end: number };
};

const readerOwner = Symbol.for("pipkin.reader.active-renderer");
// Pi expands Mermaid before parsing it into ordinary Markdown blocks. Do not
// try to recognize the resulting art by appearance or alter its source slot.
const possibleMermaidFence = /(?:`{3,}|~{3,})\s*mermaid(?=\s|$)/iu;
const viewOf = (markdown: Markdown) => markdown as unknown as View;

function assistantViews(message: AssistantMessageComponent): Markdown[] {
  const slots = (
    message as unknown as {
      markdownSlots?: { kind: string; markdown: Markdown }[];
    }
  ).markdownSlots;
  return Array.isArray(slots)
    ? slots
        .filter(
          (slot) => slot.kind === "text" && slot.markdown instanceof Markdown,
        )
        .map((slot) => slot.markdown)
    : [];
}

function wrapView(
  view: View,
  state: ViewState,
  theme: ReaderTheme,
): () => void {
  const { render, renderBlock, renderToken, theme: nativeTheme } = view;
  view.theme = {
    ...nativeTheme,
    listBullet: (text) =>
      nativeTheme.listBullet(text.replace(/^-(?= )/u, BULLET)),
    quoteBorder: (text) => theme.fg("borderMuted", text),
    code: (text) => theme.style(text, { fg: "mdCode", bg: "customMessageBg" }),
  };
  let captures: Capture[] = [];
  let current: TokenRows | undefined;
  let root: TokenRows | undefined;
  view.renderBlock = function (block, token, next, width, available) {
    root = undefined;
    renderBlock.call(
      this,
      block,
      token,
      next,
      width,
      readingWidth(token.type, available),
    );
    // renderBlock calls the wrapped renderToken synchronously. Keep metadata
    // with the same cached block, not with its position in the message.
    const trace = root as TokenRows | undefined;
    if (trace) {
      const capture = { trace, lines: block.lines };
      state.blocks.set(block, capture);
      captures.push(capture);
    }
  };
  view.renderToken = function (token, width, next, style) {
    const parent = current;
    const rows: TokenRows = {
      type: token.type,
      width,
      lines: [],
      children: [],
    };
    current = rows;
    const deepHeading = token.type === "heading" && (token.depth ?? 0) > 2;
    const nativeHeading = this.theme.heading;
    try {
      // Native H3–H6 show hashes; use the native H2 layout but with body
      // foreground so these headings remain subordinate to H1 and H2.
      if (deepHeading) {
        this.theme.heading = (text) => theme.fg("text", text);
      }
      const displayToken = deepHeading ? { ...token, depth: 2 } : token;
      let lines = renderToken.call(this, displayToken, width, next, style);
      if (!parent && token.type === "table") {
        const table = openTable(lines, this.theme.hr);
        if (table) {
          lines = table.lines;
          rows.decorations = [table.separator];
        }
      }
      if (!parent && token.type === "code") {
        const end = lines.length - (lines.at(-1) === "" ? 2 : 1);
        if (
          end > 0 &&
          stripTerminalSequences(lines[end]!) === "```" &&
          stripTerminalSequences(lines[0]!).startsWith("```")
        ) {
          const label = token.lang?.trim().split(/\s+/u, 1)[0] || "code";
          lines = [...lines];
          lines[0] = this.theme.codeBlockBorder(
            visibleWidth(label) <= width ? label : "",
          );
          lines.splice(end, 1);
          rows.decorations = [0];
          rows.codeIndent = this.theme.codeBlockIndent ?? "  ";
        }
      }
      if (token.type === "hr") {
        rows.decorations = [0];
      }
      rows.lines = lines;
      if (parent) {
        parent.children.push(rows);
      } else {
        root = rows;
      }
      return lines;
    } finally {
      this.theme.heading = nativeHeading;
      current = parent;
    }
  };
  view.render = function (width) {
    captures = [];
    const lines = render.call(this, width);
    if (state.snapshot?.lines === lines) {
      return lines;
    }
    state.snapshot = undefined;
    try {
      const cache = this.blocks?.deref();
      const tokens = this.cachedTokens?.deref()?.tokens;
      // With reference links Pi renders all blocks on each pass, bypassing
      // the block cache. Otherwise follow token order, including duplicates.
      const ordered =
        cache?.size && tokens
          ? tokens.map((token) => {
              const block = cache.get(token.raw);
              return block && state.blocks.get(block);
            })
          : captures;
      if (
        ordered.every((capture) => capture !== undefined) &&
        ordered.reduce((size, capture) => size + capture!.lines.length, 0) ===
          lines.length
      ) {
        state.snapshot = { lines, captures: ordered as Capture[] };
      }
    } catch {
      // A changed block cache must not disable presentation.
    }
    return lines;
  };
  return () => {
    Reflect.deleteProperty(view, "render");
    Reflect.deleteProperty(view, "renderToken");
    Reflect.deleteProperty(view, "renderBlock");
    view.theme = nativeTheme;
  };
}

function scrollBox(box: LayoutBox, scroll: ScrollView): LayoutBox | undefined {
  if (box.scrollView === scroll) {
    return box;
  }
  for (const child of box.children) {
    const match = scrollBox(child, scroll);
    if (match) {
      return match;
    }
  }
}

function selectedRows(
  host: Fullscreen,
  views: WeakMap<Component, ViewState>,
): SelectedRow[] | undefined {
  const bounds = host.getSelectionBounds();
  const scroll = bounds?.start.scrollView;
  const frame = host.currentLayout;
  if (!bounds || !scroll || !frame) {
    return;
  }
  const source = scrollBox(frame.root, scroll)?.scrollContentLines;
  if (!source) {
    return;
  }
  const rows: SelectedRow[] = [];
  function collect(view: Component, height: number, origin: number): boolean {
    const start = Math.max(0, bounds!.start.row - origin);
    const end = Math.min(height - 1, bounds!.end.row - origin);
    if (start > end) {
      return true;
    }
    const snapshot = views.get(view)?.snapshot;
    if (snapshot?.lines.length === height) {
      let y = 0;
      for (const capture of snapshot.captures) {
        const first = Math.max(start, y);
        const last = Math.min(end, y + capture.lines.length - 1);
        if (first <= last) {
          capture.copy ??=
            describeBlock(
              capture.trace,
              capture.lines,
              viewOf(view as Markdown).paddingX,
            ) ?? false;
          if (!capture.copy) {
            return false;
          }
          for (let row = first; row <= last; row++) {
            const i = origin + row;
            const line = source![i];
            // Pi can add terminal markers to the enclosing assistant row.
            if (
              line === undefined ||
              stripTerminalSequences(line) !==
                stripTerminalSequences(capture.lines[row - y]!)
            ) {
              return false;
            }
            rows.push({
              row: capture.copy[row - y]!,
              ...host.getSelectionColumns(line, i, bounds!),
            });
          }
        }
        y += capture.lines.length;
        if (y > end) {
          break;
        }
      }
      return true;
    }
    // Use the frame's cached child row counts, not component names or fixed
    // transcript positions. AssistantMessageComponent can add OSC markers but
    // its childLines retain the same row order and count.
    if (
      view.constructor !== Container &&
      !(view instanceof AssistantMessageComponent)
    ) {
      return false;
    }
    const childLines = (view as unknown as { childLines?: ChildLines })
      .childLines;
    if (
      !childLines ||
      childLines.height !== height ||
      childLines.children.length !== childLines.entries.length
    ) {
      return false;
    }
    let offset = origin;
    for (let i = 0; i < childLines.entries.length; i++) {
      const part = childLines.entries[i]!;
      const rows =
        part.kind === "nested" ? part.childLines.height : part.lines.length;
      if (!collect(childLines.children[i]!, rows, offset)) {
        return false;
      }
      offset += rows;
      if (offset > bounds!.end.row) {
        break;
      }
    }
    return true;
  }
  const document = (scroll as unknown as { child: Component }).child;
  if (
    document &&
    collect(document, source.length, 0) &&
    rows.length === bounds.end.row - bounds.start.row + 1
  ) {
    return rows;
  }
}

function writableMethod(
  target: object,
  name: string,
): PropertyDescriptor | undefined {
  const descriptor = Object.getOwnPropertyDescriptor(target, name);
  if (
    typeof descriptor?.value === "function" &&
    descriptor.writable &&
    descriptor.configurable
  ) {
    return descriptor;
  }
}

export function installReader(getTheme: () => ReaderTheme): () => void {
  const assistant = AssistantMessageComponent.prototype;
  const fullscreen = TuiAltScreen.prototype;
  const originalRender = writableMethod(assistant, "render");
  const originalCopy = writableMethod(fullscreen, "getActiveSelectionText");
  const methods = ["render", "renderBlock", "renderToken"];
  if (
    !originalRender ||
    !methods.every((method) => writableMethod(Markdown.prototype, method)) ||
    !Object.isExtensible(assistant) ||
    Object.hasOwn(assistant, readerOwner)
  ) {
    return () => {};
  }

  const views = new WeakMap<Component, ViewState>();
  const diagrams = new WeakMap<Markdown, { text: string; present: boolean }>();
  const lexer = new Marked();
  function containsDiagram(md: Markdown, text: string): boolean {
    if (!possibleMermaidFence.test(text)) {
      diagrams.delete(md);
      return false;
    }
    const previous = diagrams.get(md);
    if (previous?.text === text) {
      return previous.present;
    }
    const present = lexer
      .lexer(text)
      .some(
        (token) =>
          token.type === "code" &&
          token.lang?.trim().split(/\s+/u, 1)[0]?.toLowerCase() === "mermaid",
      );
    diagrams.set(md, { text, present });
    return present;
  }
  const live = new Set<WeakRef<Markdown>>();
  const forget = new FinalizationRegistry<WeakRef<Markdown>>((ref) =>
    live.delete(ref),
  );
  let active = true;
  const invalidateViews = () => {
    for (const ref of live) {
      ref.deref()?.invalidate();
    }
  };
  const render = function (
    this: AssistantMessageComponent,
    width: number,
  ): readonly string[] {
    if (!active) {
      return originalRender.value.call(this, width);
    }
    const restore: (() => void)[] = [];
    try {
      for (const md of assistantViews(this)) {
        const view = viewOf(md);
        if (
          typeof view.text !== "string" ||
          view.paddingY !== 0 ||
          typeof view.paddingX !== "number"
        ) {
          continue;
        }
        let state = views.get(md);
        if (containsDiagram(md, view.text)) {
          if (state && !state.native) {
            md.invalidate();
            state.snapshot = undefined;
            state.native = true;
          }
          continue;
        }
        if (
          Object.getPrototypeOf(md) !== Markdown.prototype ||
          !Object.isExtensible(md) ||
          !Object.getOwnPropertyDescriptor(md, "theme")?.writable ||
          methods.some((method) => Object.hasOwn(md, method))
        ) {
          continue;
        }
        if (!state) {
          const ref = new WeakRef(md);
          live.add(ref);
          forget.register(md, ref, ref);
          state = { blocks: new WeakMap() };
          views.set(md, state);
          md.invalidate();
        } else if (state.native) {
          md.invalidate();
          state.native = false;
        }
        restore.push(wrapView(view, state, getTheme()));
      }
      return originalRender.value.call(this, width);
    } catch {
      // If a private hook no longer fits, disable it without breaking the
      // native transcript or leaving a partly rendered block in its cache.
      active = false;
    } finally {
      for (const reset of restore.reverse()) {
        reset();
      }
    }
    invalidateViews();
    return originalRender.value.call(this, width);
  };
  let copyActive = true;
  const copy = function (this: Fullscreen): string | undefined {
    if (active && copyActive) {
      try {
        const rows = selectedRows(this, views);
        if (rows) {
          // An empty mapped selection (e.g. just a language label) is
          // still a selection, but should not copy decoration.
          return copyRows(rows);
        }
      } catch {
        copyActive = false;
      }
    }
    return originalCopy!.value.call(this);
  };

  Object.defineProperty(assistant, readerOwner, {
    value: render,
    configurable: true,
  });
  Object.defineProperty(assistant, "render", {
    ...originalRender,
    value: render,
  });
  if (originalCopy) {
    Object.defineProperty(fullscreen, "getActiveSelectionText", {
      ...originalCopy,
      value: copy,
    });
  }
  return () => {
    active = false;
    if (assistant.render === render) {
      Object.defineProperty(assistant, "render", originalRender);
    }
    if (
      originalCopy &&
      Object.getOwnPropertyDescriptor(fullscreen, "getActiveSelectionText")
        ?.value === copy
    ) {
      Object.defineProperty(fullscreen, "getActiveSelectionText", originalCopy);
    }
    if (
      Object.getOwnPropertyDescriptor(assistant, readerOwner)?.value === render
    ) {
      Reflect.deleteProperty(assistant, readerOwner);
    }
    invalidateViews();
    for (const ref of live) {
      forget.unregister(ref);
    }
    live.clear();
  };
}
