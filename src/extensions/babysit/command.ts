import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { literal } from "./presentation";
import type { Babysit } from "./watch";

export async function handleBabysit(
  args: string,
  ctx: Pick<ExtensionCommandContext, "cwd" | "mode" | "isIdle" | "abort">,
  watch: Babysit,
  send: (message: string) => void,
) {
  const command = args.trim();
  try {
    if (command === "stop") {
      const cancelRound = watch.investigating && !ctx.isIdle();
      const stopped = watch.stop(true);
      if (cancelRound) {
        ctx.abort();
      }
      await stopped;
    } else if (command === "status") {
      watch.status();
    } else if (command && !command.startsWith("https://")) {
      send(
        "**Babysit:** Use `/babysit [PR URL]`, `/babysit status`, or `/babysit stop`. Reply in the conversation to direct the agent's work.",
      );
    } else if (ctx.mode !== "tui" && ctx.mode !== "rpc") {
      send("**Babysit:** Use an interactive Pi session to tend a PR.");
    } else {
      await watch.start(ctx.cwd, command);
    }
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      return;
    }
    send(
      `**Babysit:** ${error instanceof Error ? literal(error.message, 400) : "The operation failed."}`,
    );
  }
}
