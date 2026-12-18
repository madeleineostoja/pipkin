import type { Usage } from "@earendil-works/pi-ai";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";

function recordedUsage(entry: SessionEntry): Usage | undefined {
  switch (entry.type) {
    case "message":
      if (
        entry.message.role === "assistant" ||
        entry.message.role === "toolResult"
      ) {
        // Pi already aggregates nested calls into the top-level tool result.
        return entry.message.usage;
      }
      return undefined;
    case "usage":
    case "compaction":
    case "branch_summary":
      return entry.usage;
    default:
      return undefined;
  }
}

export function getAverageCacheHitRate(
  entries: readonly SessionEntry[],
): number | undefined {
  let totalCacheRead = 0;
  let totalCacheWrite = 0;
  let totalPromptTokens = 0;

  for (const entry of entries) {
    const usage = recordedUsage(entry);
    if (!usage) {
      continue;
    }
    totalCacheRead += usage.cacheRead;
    totalCacheWrite += usage.cacheWrite;
    totalPromptTokens += usage.input + usage.cacheRead + usage.cacheWrite;
  }

  if (totalCacheRead === 0 && totalCacheWrite === 0) {
    return undefined;
  }
  return totalPromptTokens > 0
    ? (totalCacheRead / totalPromptTokens) * 100
    : undefined;
}
