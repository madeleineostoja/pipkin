import { readFileSync } from "node:fs";
import { join } from "node:path";

export const PUBLIC_BUILTIN_TYPES = ["Explore", "Review"] as const;
export type PublicBuiltinType = (typeof PUBLIC_BUILTIN_TYPES)[number];

export function loadRoleInstructions(
  agentDir: string,
  type: PublicBuiltinType,
): string | undefined {
  const path = join(agentDir, "pipkin", "agents", `${type.toLowerCase()}.md`);
  try {
    return (
      new TextDecoder("utf-8", { fatal: true })
        .decode(readFileSync(path))
        .trim() || undefined
    );
  } catch {
    return undefined;
  }
}

export const EXPLORE_DESC =
  "Read-only exploration agent for non-trivial codebase discovery. Use it to locate and trace symbols, references, behavior, and wiring across files; it can combine LSP semantic queries with text search and source reads while keeping the search trail out of the caller's context. Skip it when one targeted LSP query or one or two direct reads are enough. Not for code review, implementation, or conclusions requiring full-file analysis.";

export const REVIEW_DESC =
  "Independent read-only reviewer for concrete code artifacts (PRs, commits, patches, staged/unstaged diffs). Its fresh context provides an unanchored second pass over correctness, safety, verification, scope, and maintainability. Do NOT use for routine small edits, open-ended discovery, locating code, debugging, or broad audits without a concrete artifact to review.";
