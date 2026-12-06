import type { Usage } from "@earendil-works/pi-ai";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";

type RecordedUsage = {
  usage: Usage;
  provider?: string;
  model?: string;
};

export function* recordedUsage(
  entries: readonly SessionEntry[],
): Generator<RecordedUsage> {
  for (const entry of entries) {
    if (entry.type === "message") {
      const message = entry.message;
      if (message.role === "assistant") {
        yield {
          usage: message.usage,
          provider: message.provider,
          model: message.responseModel ?? message.model,
        };
      } else if (message.role === "toolResult" && message.usage) {
        // Pi already aggregates nested calls into the top-level tool result.
        yield { usage: message.usage };
      }
    } else if (entry.type === "usage") {
      yield entry;
    } else if (
      (entry.type === "compaction" || entry.type === "branch_summary") &&
      entry.usage
    ) {
      yield { usage: entry.usage };
    }
  }
}
