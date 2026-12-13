import {
  sliceByColumn,
  stripTerminalSequences,
  visibleWidth,
} from "@earendil-works/pi-tui";

export const PROSE_WIDTH = 90;
export const BULLET = "•";

export function readingWidth(type: string, available: number): number {
  switch (type) {
    case "paragraph":
    case "heading":
    case "list":
    case "blockquote":
    case "hr":
      return Math.min(PROSE_WIDTH, available);
    default:
      return available;
  }
}

// Use Pi's table widths and rendered cells. The top border identifies the exact
// separator columns; a box-drawing character inside a cell is still content.
export function openTable(
  lines: readonly string[],
  rule: (text: string) => string,
): { lines: string[]; separator: number } | undefined {
  const top = lines[0];
  if (!top || !/^┌─+(?:┬─+)*┐$/u.test(top)) {
    return;
  }
  const widths = top
    .slice(1, -1)
    .split("┬")
    .map((cell) => cell.length);
  const divider = `├${widths.map((width) => "─".repeat(width)).join("┼")}┤`;
  const bottom = `└${widths.map((width) => "─".repeat(width)).join("┴")}┘`;
  const result: string[] = [];
  let separator = -1;
  let closed = false;
  for (const line of lines.slice(1)) {
    if (closed) {
      if (line !== "") {
        return;
      }
      result.push(line);
    } else if (line === divider) {
      if (separator >= 0) {
        continue;
      }
      separator = result.length;
      result.push(
        rule(widths.map((width) => "─".repeat(width - 2)).join("   ")),
      );
    } else if (line === bottom) {
      closed = true;
    } else {
      const plain = stripTerminalSequences(line);
      if (
        !line.startsWith("│ ") ||
        !line.endsWith(" │") ||
        visibleWidth(plain) !== top.length
      ) {
        return;
      }
      const cells = [];
      let col = 2;
      for (const width of widths) {
        cells.push(sliceByColumn(plain, col, width - 2, true));
        col += width + 1;
      }
      const expected = cells.join("   ");
      let boundary = widths[0]!;
      let column = 0;
      let replaced = 0;
      const row = line
        .replaceAll(/ │ /gu, (marker, index: number) => {
          if (visibleWidth(line.slice(0, index)) !== boundary) {
            return marker;
          }
          boundary += (widths[++column] ?? 0) + 1;
          replaced++;
          return "   ";
        })
        .slice(2, -2);
      if (
        replaced !== widths.length - 1 ||
        stripTerminalSequences(row) !== expected
      ) {
        return;
      }
      result.push(row);
    }
  }
  if (closed && separator >= 0) {
    return { lines: result, separator };
  }
}
