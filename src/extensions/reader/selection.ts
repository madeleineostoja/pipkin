import {
  sliceByColumn,
  stripTerminalSequences,
  visibleWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import { BULLET } from "./presentation.js";

type Link = { start: number; end: number; url: string };
type LogicalLine = { text: string; links: Link[] };
type Fragment = { text: string; start: number; offset: number };
type CopyRow = (Fragment & { line: LogicalLine; part: number }) | null;

export type TokenRows = {
  type: string;
  width: number;
  lines: readonly string[];
  children: TokenRows[];
  // Rows that contain a visual label/rule instead of selectable text.
  decorations?: number[];
  codeIndent?: string;
};

function linksIn(styled: string): Link[] {
  const links: Link[] = [];
  // Pi emits OSC 8 before and after the label. Read it before stripping ANSI,
  // including when the label will occupy more than one screen row.
  const escape = "\x1b";
  const bell = "\x07";
  const osc = new RegExp(
    `${escape}\\]8;[^;]*;([^${bell}${escape}]*)(?:${bell}|${escape}\\\\)`,
    "gu",
  );
  let open: { start: number; url: string } | undefined;
  let offset = 0;
  let previous = 0;
  for (const match of styled.matchAll(osc)) {
    offset += stripTerminalSequences(
      styled.slice(previous, match.index),
    ).length;
    previous = match.index + match[0].length;
    const url = match[1]!;
    if (!url && open && offset > open.start) {
      links.push({ ...open, end: offset });
    }
    open = url ? { start: offset, url } : undefined;
  }
  return links;
}

function fragments(styled: string, width: number): Fragment[] | undefined {
  const source = stripTerminalSequences(styled);
  let offset = 0;
  const result: Fragment[] = [];
  for (const wrapped of wrapTextWithAnsi(styled, width)) {
    const text = stripTerminalSequences(wrapped);
    // Native wrapping may discard whitespace. Locate the fragment in its own
    // logical line, but never realign past a non-whitespace character.
    while (
      !source.startsWith(text, offset) &&
      /\s/u.test(source[offset] ?? "")
    ) {
      offset++;
    }
    if (!source.startsWith(text, offset)) {
      return;
    }
    result.push({ text, offset, start: 0 });
    offset += text.length;
  }
  if (source.slice(offset).trim() === "") {
    return result;
  }
}

function describeLine(
  styled: string,
  width: number,
  prefix: string,
  firstPrefix: string,
  indent: number,
): CopyRow[] | undefined {
  const parts = fragments(styled, width);
  if (!parts) {
    return;
  }
  const lead = firstPrefix.replace(BULLET, "-");
  const line = {
    text: lead + stripTerminalSequences(styled).slice(indent),
    links: linksIn(styled).map(({ start, end, url }) => ({
      start: start + lead.length - indent,
      end: end + lead.length - indent,
      url,
    })),
  };
  return parts.map(({ text, offset }, part) => {
    const skip = Math.min(text.length, Math.max(0, indent - offset));
    return {
      start:
        visibleWidth(prefix) -
        (part === 0 ? visibleWidth(firstPrefix) : 0) +
        visibleWidth(text.slice(0, skip)),
      text: (part === 0 ? firstPrefix : "") + text.slice(skip),
      offset: part === 0 ? 0 : Math.max(offset - indent, 0) + lead.length,
      line,
      part,
    };
  });
}

// The inner list/quote layout adds prefixes after wrapping its children. Use
// those children's render calls, in order, and require the expected prefix
// width and exact content on each row. Complex nested blocks fall back to Pi.
function nestedRows(
  root: TokenRows,
  lines: readonly string[],
): CopyRow[] | undefined {
  const output: CopyRow[] = [];
  const skipEmpty = () => {
    while (
      output.length < lines.length &&
      /^(?:│ )* *$/u.test(lines[output.length]!)
    ) {
      output.push({
        text: "",
        start: 0,
        offset: 0,
        part: 0,
        line: { text: "", links: [] },
      });
    }
  };
  function visit(token: TokenRows): boolean {
    if (token.type === root.type) {
      return token.children.every(visit);
    }
    if (!["paragraph", "text", "heading", "space"].includes(token.type)) {
      return false;
    }
    const prefixWidth = root.width - token.width;
    for (const styled of token.lines.flatMap((line) => line.split("\n"))) {
      if (stripTerminalSequences(styled) === "") {
        continue;
      }
      skipEmpty();
      const prefix = sliceByColumn(
        lines[output.length] ?? "",
        0,
        prefixWidth,
        true,
      );
      const first = root.type === "list" ? prefix : "";
      const continuation =
        root.type === "list" ? " ".repeat(prefixWidth) : prefix;
      if (
        visibleWidth(prefix) !== prefixWidth ||
        (root.type === "list"
          ? !/^ *(?:(?:[-+*•]|\d+[.)]) (?:\[[ xX]\] )?)?$/u.test(prefix)
          : !/^(?:│ )*$/u.test(prefix))
      ) {
        return false;
      }
      const rows = describeLine(styled, token.width, continuation, first, 0);
      if (!rows) {
        return false;
      }
      for (const row of rows) {
        if (!row) {
          return false;
        }
        const expected =
          (row.part === 0 ? prefix.slice(0, row.start) : continuation) +
          row.text;
        if (lines[output.length] !== expected) {
          return false;
        }
        output.push(row);
      }
    }
    return true;
  }
  if (!visit(root)) {
    return;
  }
  skipEmpty();
  if (output.length === lines.length) {
    return output;
  }
}

export function describeBlock(
  token: TokenRows,
  lines: readonly string[],
  padding: number,
): CopyRow[] | undefined {
  if (token.type === "table" && !token.decorations) {
    return;
  }
  const plainLines = lines.map(stripTerminalSequences);
  const output: CopyRow[] = [];
  if (token.type === "list" || token.type === "blockquote") {
    const physical = token.lines.flatMap((line) =>
      wrapTextWithAnsi(line, token.width).map(stripTerminalSequences),
    );
    const nested = nestedRows(token, physical);
    if (!nested) {
      return;
    }
    output.push(...nested);
  } else {
    for (const [index, logical] of token.lines.entries()) {
      const decorative = token.decorations?.includes(index);
      const indent =
        !decorative &&
        token.codeIndent &&
        stripTerminalSequences(logical).startsWith(token.codeIndent)
          ? token.codeIndent.length
          : 0;
      for (const styled of logical.split("\n")) {
        const rows = describeLine(styled, token.width, "", "", indent);
        if (!rows) {
          return;
        }
        if (token.type === "table") {
          for (const row of rows) {
            if (row) {
              row.text = row.text.trimEnd();
            }
          }
        }
        output.push(...(decorative ? rows.map(() => null) : rows));
      }
    }
  }
  if (output.length !== lines.length) {
    return;
  }
  // Verify each selectable span against the final block, not just the output
  // of the inner renderer. An incompatible wrap/layout must not corrupt copy.
  for (let i = 0; i < output.length; i++) {
    const row = output[i];
    if (!row) {
      continue;
    }
    row.start += padding;
    if (
      sliceByColumn(plainLines[i]!, row.start, visibleWidth(row.text), true) !==
      row.text
    ) {
      return;
    }
  }
  return output;
}

export type SelectedRow = { row: CopyRow; start: number; end: number };

function serialize(line: LogicalLine, start: number, end: number): string {
  let text = "";
  for (const link of line.links) {
    if (link.start < start || link.end > end || /[<>\s\\]/u.test(link.url)) {
      continue;
    }
    const label = line.text.slice(link.start, link.end);
    if (label === link.url || `mailto:${label}` === link.url) {
      continue;
    }
    const url = /[()]/u.test(link.url) ? `<${link.url}>` : link.url;
    text +=
      line.text.slice(start, link.start) +
      `[${label.replace(/[\\[\]]/gu, "\\$&")}](${url})`;
    start = link.end;
  }
  return text + line.text.slice(start, end);
}

export function copyRows(rows: SelectedRow[]): string {
  const lines: string[] = [];
  let active:
    | { line: LogicalLine; start: number; end: number; part: number }
    | undefined;
  const flush = () => {
    if (active) {
      lines.push(serialize(active.line, active.start, active.end));
    }
    active = undefined;
  };
  for (const { row, start, end } of rows) {
    if (!row) {
      flush();
      continue;
    }
    const from = Math.max(0, start - row.start);
    const to = Math.max(0, end - row.start);
    const offset = row.offset + sliceByColumn(row.text, 0, from, true).length;
    const text = sliceByColumn(row.text, from, to - from, true);
    if (active?.line === row.line && active.part + 1 === row.part) {
      if (text) {
        active.end = offset + text.length;
      }
      active.part = row.part;
    } else {
      flush();
      // Pi can wrap leading indentation onto a visually empty first
      // row. Crossing that row selects the indentation, but starting on
      // the next (visible) row does not.
      const includesStart = row.part === 0 && !row.text && start <= row.start;
      if (text || !row.line.text || includesStart) {
        active = {
          line: row.line,
          start: offset,
          end: offset + text.length,
          part: row.part,
        };
      }
    }
  }
  flush();
  return lines.join("\n");
}
