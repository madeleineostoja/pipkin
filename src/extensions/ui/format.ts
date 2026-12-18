import { basename } from "node:path";
import {
  sliceByColumn,
  truncateToWidth,
  visibleWidth,
} from "@earendil-works/pi-tui";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { formatCompactTokens } from "#lib/ui/metrics";
import { parsePipkinStatusKey } from "./status.js";

export type ThinkingLevel =
  | "off"
  | "minimal"
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max";
export type FooterModel =
  | {
      name?: string;
      id?: string;
      provider?: string;
      dispatched?: {
        name?: string;
        id: string;
        provider: string;
        thinkingLevel?: ThinkingLevel;
      };
    }
  | undefined;
export type ContextUsageInfo =
  | { percent: number | null; contextWindow: number }
  | undefined;

export function formatModelName(
  model: FooterModel,
  includeProvider = false,
): string {
  const name = model?.name || model?.id;
  if (!name) {
    return "no model";
  }
  if (includeProvider && model?.provider) {
    return `(${model.provider}) ${name}`;
  }
  return name;
}

export function formatThinking(level: ThinkingLevel, theme: Theme): string {
  const token =
    `thinking${level.charAt(0).toUpperCase() + level.slice(1)}` as Parameters<
      Theme["fg"]
    >[0];
  return theme.fg(token, `(${level})`);
}

export function getContextColor(
  percent: number | null,
): Parameters<Theme["fg"]>[0] {
  if (percent === null) {
    return "dim";
  }
  if (percent >= 90) {
    return "error";
  }
  if (percent >= 70) {
    return "warning";
  }
  return "muted";
}

export function formatContextPercent(
  percent: number | null,
  theme: Theme,
): string {
  const num = percent === null ? "?" : `${Math.round(percent)}`;
  return theme.fg(getContextColor(percent), `${num}%`);
}

const MIN_NAME_WIDTH = 10;

function shortenName(name: string, width: number): string {
  const full = visibleWidth(name);
  if (full <= width) {
    return name;
  }
  const head = Math.floor(width / 2);
  const tail = width - head - 1;
  return (
    sliceByColumn(name, 0, head, true) +
    "…" +
    sliceByColumn(name, full - tail, tail, true)
  );
}

export type FooterLeftSegment = (width: number) => string;

export function buildFooterLeftSegment(
  cwd: string,
  branch: string | null,
  theme: Theme,
): FooterLeftSegment {
  const name = basename(cwd) || cwd;
  const accent = (text: string) => theme.bold(theme.fg("accent", text));
  if (!branch || name === branch) {
    const prefix = branch ? " " : "";
    return (width) =>
      accent(
        prefix +
          shortenName(
            name,
            Math.max(MIN_NAME_WIDTH, width - visibleWidth(prefix)),
          ),
      );
  }

  const separator = ` ${theme.fg("dim", "on")} `;
  const overhead = visibleWidth(separator + " ");
  const directoryWidth = visibleWidth(name);
  const branchWidth = visibleWidth(branch);
  return (width) => {
    const budget = Math.max(0, width - overhead);
    // Split evenly, giving any space a short name doesn't need to its neighbour.
    const directory = Math.max(
      MIN_NAME_WIDTH,
      Math.floor(budget / 2),
      budget - branchWidth,
    );
    const ref = Math.max(
      MIN_NAME_WIDTH,
      budget - Math.min(directoryWidth, directory),
    );
    return (
      accent(shortenName(name, directory)) +
      separator +
      accent(" " + shortenName(branch, ref))
    );
  };
}

export function formatCacheHitRate(rate: number): string {
  return `󰃨 ${Math.round(rate)}%`;
}

export function buildRightSegment(
  model: FooterModel,
  thinkingLevel: ThinkingLevel,
  contextUsage: ContextUsageInfo,
  theme: Theme,
  includeWindow: boolean,
  includeProvider = false,
  cacheHitRate?: number,
): string {
  const parts: string[] = [];
  let modelPart = `${theme.fg("muted", formatModelName(model, includeProvider))} ${formatThinking(thinkingLevel, theme)}`;
  if (model?.dispatched) {
    modelPart += ` ${theme.fg("dim", "→")} ${theme.fg("muted", formatModelName(model.dispatched, includeProvider))}`;
    if (model.dispatched.thinkingLevel) {
      modelPart += ` ${formatThinking(model.dispatched.thinkingLevel, theme)}`;
    }
  }
  parts.push(modelPart);

  if (cacheHitRate !== undefined) {
    parts.push(theme.fg("muted", formatCacheHitRate(cacheHitRate)));
  }

  const percent = contextUsage?.percent ?? null;
  const contextColor = getContextColor(percent);
  const ctxPercent = formatContextPercent(percent, theme);
  const ctxLabel = theme.fg(contextColor, "󰔚");

  let ctxPart: string;
  if (includeWindow && contextUsage) {
    const windowText = theme.fg(
      "dim",
      `(${formatCompactTokens(contextUsage.contextWindow)})`,
    );
    ctxPart = `${ctxLabel}  ${ctxPercent} ${windowText}`;
  } else {
    ctxPart = `${ctxLabel}  ${ctxPercent}`;
  }
  parts.push(ctxPart);

  return parts.join(theme.fg("dim", " · "));
}

/* eslint-disable no-control-regex */
const SGR_ANSI_PATTERN = new RegExp("\\x1b\\[[0-9;]*m", "g");
const OSC_ANSI_PATTERN = new RegExp(
  "\\x1b\\][^\\x07]*(?:\\x07|\\x1b\\\\)",
  "g",
);
const CSI_ANSI_PATTERN = new RegExp("\\x1b\\[[0-?]*[ -/]*[@-~]", "g");
const UNSUPPORTED_ESC_PATTERN = new RegExp("\\x1b.", "g");
const CONTROL_PATTERN = new RegExp(
  "[\\x00-\\x08\\x0b\\x0c\\x0e-\\x1f\\x7f-\\x9f]",
  "g",
);
/* eslint-enable no-control-regex */

export function sanitizeStatusText(text: string): string {
  const sgrCodes: string[] = [];
  return text
    .replace(SGR_ANSI_PATTERN, (code) => {
      const index = sgrCodes.push(code) - 1;
      return `\u{e000}${index}\u{e001}`;
    })
    .replace(/[\r\n\t]/g, " ")
    .replace(OSC_ANSI_PATTERN, "")
    .replace(CSI_ANSI_PATTERN, "")
    .replace(UNSUPPORTED_ESC_PATTERN, "")
    .replace(CONTROL_PATTERN, "")
    .replace(
      /\u{e000}(\d+)\u{e001}/gu,
      (_match, index: string) => sgrCodes[Number(index)] ?? "",
    )
    .replace(/ +/g, " ")
    .trim();
}

export function hasAnsi(text: string): boolean {
  return text.includes("\x1b");
}

const PRIVATE_USE_GLYPH_PATTERN =
  /[\u{e000}-\u{f8ff}\u{f0000}-\u{ffffd}\u{100000}-\u{10fffd}]/u;
const GENERIC_STATUS_ICON = "";

export function hasPrivateUseGlyph(text: string): boolean {
  return PRIVATE_USE_GLYPH_PATTERN.test(text);
}

export function buildStatusLine(
  statuses: ReadonlyMap<string, string>,
  theme: Theme,
): string {
  const sorted = Array.from(statuses.entries())
    .sort(([a], [b]) => {
      const aStatus = parsePipkinStatusKey(a);
      const bStatus = parsePipkinStatusKey(b);
      if (aStatus && bStatus) {
        return aStatus.priority === bStatus.priority
          ? a.localeCompare(b)
          : aStatus.priority - bStatus.priority;
      }
      if (aStatus) {
        return -1;
      }
      if (bStatus) {
        return 1;
      }
      return a.localeCompare(b);
    })
    .map(([, text]) => {
      const sanitized = sanitizeStatusText(text);
      const styled = hasAnsi(sanitized)
        ? sanitized
        : theme.fg("muted", sanitized);
      if (!sanitized || hasPrivateUseGlyph(sanitized)) {
        return styled;
      }
      return `${theme.fg("muted", GENERIC_STATUS_ICON)} ${styled}`;
    });
  return sorted.join("  ");
}

export function buildFooterLines(
  width: number,
  left: string | FooterLeftSegment,
  rightWithWindow: string,
  rightWithoutWindow: string,
  statuses: ReadonlyMap<string, string>,
  theme: Theme,
): string[] {
  const lines: string[] = [];
  const minGap = 2;
  let right = rightWithWindow;
  const fitLeft = (detail: string) =>
    typeof left === "string"
      ? left
      : left(width - minGap - visibleWidth(detail));
  let identity = fitLeft(right);
  if (visibleWidth(identity) + minGap + visibleWidth(right) > width) {
    right = rightWithoutWindow;
    identity = fitLeft(right);
  }

  const remaining = width - visibleWidth(identity);
  if (remaining <= minGap) {
    lines.push(truncateToWidth(identity, width));
  } else {
    const detail = truncateToWidth(right, remaining - minGap, "");
    lines.push(
      identity + " ".repeat(remaining - visibleWidth(detail)) + detail,
    );
  }

  if (statuses.size > 0) {
    const statusLine = buildStatusLine(statuses, theme);
    lines.push(truncateToWidth(statusLine, width));
  }

  return lines;
}
