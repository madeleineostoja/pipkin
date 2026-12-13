import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { installReader } from "./pi-adapter.js";

export default function (pi: ExtensionAPI): void {
  let dispose: (() => void) | undefined;
  pi.on("session_start", (_event, ctx) => {
    dispose?.();
    dispose =
      ctx.mode === "tui" ? installReader(() => ctx.ui.theme) : undefined;
  });
  pi.on("session_shutdown", () => {
    dispose?.();
    dispose = undefined;
  });
}
