import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { historyFor } from "./tools.ts";

function size(bytes: number) {
  return bytes < 1024
    ? `${bytes} B`
    : bytes < 1024 * 1024
      ? `${(bytes / 1024).toFixed(1)} KiB`
      : `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

export async function handleHistoryCommand(
  agentDir: string,
  args: string,
  ctx: ExtensionCommandContext,
) {
  const action = args.trim();
  try {
    if (action !== "" && action !== "rebuild") {
      throw new Error("Use /history or /history rebuild.");
    }
    const history = await historyFor(agentDir, ctx);
    if (action === "rebuild") {
      await history.reset();
      ctx.ui.notify(
        "History index cleared; the next search rebuilds it. Original evidence is unchanged.",
        "info",
      );
      return;
    }
    const status = await history.status();
    ctx.ui.notify(
      `History: ${size(status.indexedBytes)} index, ${size(status.archiveBytes)} child transcripts. Captures across all projects: ${size(status.captureBytes)}.\n` +
        "Use /history rebuild to reset the index.",
      "info",
    );
  } catch (cause) {
    ctx.ui.notify(
      cause instanceof Error
        ? cause.message
        : "Project History is unavailable.",
      "warning",
    );
  }
}
