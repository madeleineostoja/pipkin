import type {
  ExtensionAPI,
  ExtensionContext,
  SessionStartEvent,
} from "@earendil-works/pi-coding-agent";
import { getAverageCacheHitRate } from "./cache-hit-rate.js";
import { getFooterModel } from "./model.js";
import {
  buildFooterLines,
  buildFooterLeftSegment,
  buildRightSegment,
} from "./format.js";

export function installFooter(pi: ExtensionAPI): void {
  pi.on(
    "session_start",
    async (_event: SessionStartEvent, ctx: ExtensionContext) => {
      if (ctx.mode !== "tui") {
        return;
      }

      ctx.ui.setFooter((tui, theme, footerData) => {
        const unsub = footerData.onBranchChange(() => tui.requestRender());

        return {
          dispose: unsub,
          invalidate() {},
          render(width: number): string[] {
            const branch = footerData.getGitBranch();
            const left = buildFooterLeftSegment(ctx.cwd, branch, theme);

            const model = ctx.model;
            const thinkingLevel = pi.getThinkingLevel();
            const branchEntries = ctx.sessionManager.getBranch();
            const contextUsage = ctx.getContextUsage();
            const footerModel = getFooterModel(
              model,
              branchEntries,
              ctx.modelRegistry,
            );
            const cacheHitRate = getAverageCacheHitRate(branchEntries);

            const rightWithWindow = buildRightSegment(
              footerModel,
              thinkingLevel,
              contextUsage,
              theme,
              true,
              false,
              cacheHitRate,
            );

            const rightWithoutWindow = buildRightSegment(
              footerModel,
              thinkingLevel,
              contextUsage,
              theme,
              false,
              false,
              cacheHitRate,
            );

            return buildFooterLines(
              width,
              left,
              rightWithWindow,
              rightWithoutWindow,
              footerData.getExtensionStatuses(),
              theme,
            );
          },
        };
      });
    },
  );
}
