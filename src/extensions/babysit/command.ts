import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { compact } from "./state";
import type { Babysit } from "./watch";

export async function handleBabysit(
  args: string,
  ctx: ExtensionCommandContext,
  watch: Babysit,
  send: (message: string) => void,
) {
  const command = args.trim();
  try {
    if (command === "stop") {
      await watch.stop(true);
    } else if (command === "status") {
      watch.status();
    } else {
      const decision = /^(approve|decline) ([a-z\d]+)$/.exec(command);
      if (decision) {
        if (decision[1] === "approve") {
          await watch.approve(ctx.cwd, decision[2]);
        } else {
          watch.decline(decision[2]);
        }
      } else if (command && !command.startsWith("https://")) {
        send(
          "Use /babysit [PR URL], /babysit status, or /babysit stop. For a pending action use the approval ID shown in chat.",
        );
      } else if (ctx.mode !== "tui" && ctx.mode !== "rpc") {
        send(
          "Babysit needs an interactive Pi session that can continue the watch and request your input.",
        );
      } else {
        await watch.start(ctx.cwd, command, (commits) =>
          ctx.ui.confirm(
            "GitHub auto-merge is enabled",
            `The following startup commits may cause the PR to merge. Push them?\n${commits}`,
          ),
        );
      }
    }
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      return;
    }
    send(
      `Babysit: ${error instanceof Error ? compact(error.message, 420) : "The operation failed."}`,
    );
  }
}
