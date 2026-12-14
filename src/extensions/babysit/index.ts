import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createActivityPublisher } from "#ui/activity";
import { handleBabysit } from "./command";
import { listen } from "./events";
import { HANDOFF, STEWARDSHIP } from "./guidance";
import { registerWorkTool } from "./tool";
import { Babysit } from "./watch";

export default function (pi: ExtensionAPI) {
  let activity: ReturnType<typeof createActivityPublisher> | undefined;
  let idle = () => false;
  const send = (content: string) =>
    pi.sendMessage(
      { customType: "babysit", content, display: true },
      { triggerTurn: false },
    );
  const watch = new Babysit({
    exec: (file, args, options) => pi.exec(file, args, options),
    activity: {
      upsert: (record) => activity?.upsert(record) ?? false,
      remove: (id) => activity?.remove(id) ?? false,
    },
    listen,
    send,
    investigate: (content) =>
      pi.sendMessage(
        { customType: "babysit-investigation", content, display: false },
        { deliverAs: "followUp", triggerTurn: true },
      ),
    idle: () => idle(),
  });
  pi.registerCommand("babysit", {
    description:
      "Get the checked-out GitHub PR ready to merge. Use [PR URL], status, or stop.",
    handler: async (args, ctx) => {
      idle = () => ctx.isIdle() && !ctx.hasPendingMessages();
      await handleBabysit(args, ctx, watch, send);
    },
  });
  registerWorkTool(pi, watch);
  pi.on("session_start", () => {
    activity = createActivityPublisher(pi.events, "babysit");
  });
  pi.on("before_agent_start", (event) => {
    if (watch.active) {
      event.systemPromptOptions.sections.babysit = STEWARDSHIP;
    }
    if (watch.handedOff) {
      event.systemPromptOptions.sections.babysit_merge = HANDOFF;
    }
  });
  pi.on("message_start", ({ message }) => {
    if (message.role === "user") {
      watch.userMessage();
    }
  });
  pi.on("agent_settled", () => watch.settled());
  pi.on("session_shutdown", async () => {
    await watch.stop(false);
    activity?.dispose();
    activity = undefined;
  });
}
