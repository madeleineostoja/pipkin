import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
  toolCallRenderer,
  toolResultRenderer,
} from "#lib/ui/tool-result-renderer";
import { compact } from "./state";
import type { Babysit } from "./watch";

const kind = <T extends string>(value: T, description: string) =>
  Type.Literal(value, { description });
const text = (description: string, maxLength = 320) =>
  Type.String({ description, minLength: 1, maxLength });
const watch = text(
  "Exact active watch ID returned by inspect; it binds actions to this watch.",
  64,
);
const version = text(
  "Exact version of this work item from inspect; refresh and reconsider if it changed.",
  32,
);
const offset = Type.Optional(
  Type.Integer({
    minimum: 0,
    maximum: 100_000,
    description:
      "Next offset from the preceding page; defaults to the first page.",
  }),
);
const unresolved = [
  kind(
    "awaiting-user",
    "The user needs to answer the concrete decision described in your reply.",
  ),
  kind(
    "awaiting-external",
    "A reviewer, CI or another external actor needs to act.",
  ),
  kind(
    "blocked",
    "Progress stopped and needs recovery. Describe the next useful step.",
  ),
];
const parameters = Type.Object({
  operation: Type.Union(
    [
      Type.Object({
        kind: kind(
          "inspect",
          "Read the current watch, published and local revisions, blockers, and paged work.",
        ),
        offset,
      }),
      Type.Object({
        kind: kind(
          "discussion",
          "Read the discussion and its replies as external evidence.",
        ),
        watch,
        id: text(
          "GitHub discussion ID, the part after review: in a review work ID.",
          240,
        ),
        offset,
      }),
      Type.Object({
        kind: kind(
          "progress",
          "Update the live Activity description, without posting a chat message.",
        ),
        watch,
        summary: text("Short description of work currently underway.", 170),
      }),
      Type.Object({
        kind: kind(
          "report",
          "Record what happened to the current work, including outstanding decisions.",
        ),
        watch,
        items: Type.Array(
          Type.Object({
            id: text("Exact work ID from inspect.", 260),
            version,
            disposition: Type.Union(
              [
                kind(
                  "assessed",
                  "No further action needed on this evidence; does not waive GitHub requirements.",
                ),
                ...unresolved,
              ],
              { description: "Current disposition of this item only." },
            ),
            summary: text(
              "Verified conclusion or remaining decision, dependency, or recovery step.",
            ),
          }),
          {
            maxItems: 32,
            description:
              "Work item outcomes to record together. Use an empty list for a watch-level update.",
          },
        ),
        followUp: Type.Optional(
          Type.Object(
            {
              summary: text(
                "Incomplete outcome and its next step, for example an authorised re-review request that failed after the thread was resolved.",
              ),
              disposition: Type.Union(unresolved, {
                description: "Why this follow-up is still open.",
              }),
            },
            {
              description:
                "New obligation that must remain visible even after its source finding disappears. Report against its existing work ID to update or clear it.",
            },
          ),
        ),
        completed: Type.Optional(
          text(
            "One recent durable outcome for status; omit routine activity and duplicate outcomes.",
            240,
          ),
        ),
        authority: Type.Optional(
          Type.String({
            maxLength: 1000,
            description:
              "Record only standing watch instructions explicitly granted by the user, including scope and limits. Omit to leave unchanged; empty clears. This record does not grant authority.",
          }),
        ),
      }),
      Type.Object({
        kind: kind(
          "reconcile",
          "Refresh GitHub and checkout evidence before acting or after changing remote or local state.",
        ),
        watch,
      }),
      Type.Object({
        kind: kind(
          "handoff",
          "Hand off a merge-ready PR after independently assessing it. Revalidates and keeps watching if a merge queue is required. Does not merge.",
        ),
        watch,
        version,
      }),
      Type.Object({
        kind: kind(
          "validate-merge",
          "Refresh and check the prior handoff after explicit user direction to merge or enqueue. Does not submit an operation.",
        ),
        head: Type.String({
          pattern: "^[0-9a-f]{40}$",
          description:
            "Full published SHA named in the conversational handoff the user is acting on.",
        }),
      }),
    ],
    {
      description:
        "Stewardship coordination operation, not a Git or GitHub mutation.",
    },
  ),
});

const render = toolResultRenderer({
  summary: (result) =>
    (result.details as { summary?: string } | undefined)?.summary ??
    "Babysit coordination",
});

export function registerWorkTool(pi: ExtensionAPI, watch: Babysit) {
  pi.registerTool({
    name: "babysit_work",
    label: "Babysit work",
    namespace: {
      name: "babysit",
      description:
        "Coordinate stewardship of the pull request in the active watch.",
    },
    exposure: "deferred",
    description:
      "Inspect and coordinate an active Babysit watch or revalidate its merge handoff. Cannot start a watch, edit the checkout, publish, approve or merge.",
    parameters,
    renderCall: toolCallRenderer({
      name: "babysit_work",
      pending: "Checking the watch…",
    }),
    renderResult: render,
    async execute(_id, { operation: op }, abort) {
      const signal = abort ?? new AbortController().signal;
      const result = (summary: string, value?: unknown) => ({
        content: [
          {
            type: "text" as const,
            text: value === undefined ? summary : JSON.stringify(value),
          },
        ],
        details: { summary },
      });
      try {
        signal.throwIfAborted();
        switch (op.kind) {
          case "inspect":
            return result(
              "Current watch and outstanding work",
              watch.inspect(op.offset ?? 0),
            );
          case "discussion":
            return result(
              "Review discussion evidence",
              watch.discussion(op.watch, op.id, op.offset ?? 0),
            );
          case "progress":
            watch.progress(op.watch, op.summary);
            return result("Updated Activity");
          case "report":
            watch.report(op.watch, op.items, op);
            return result("Recorded stewardship outcomes");
          case "reconcile":
            return result(
              "Refreshed GitHub and checkout evidence",
              await watch.reconcile(op.watch, signal),
            );
          case "handoff": {
            const handoff = await watch.handoff(op.watch, op.version, signal);
            return result(
              handoff.watching
                ? "Ready to enqueue · still watching"
                : "Watch finished · no merge submitted",
              handoff,
            );
          }
          case "validate-merge":
            return result(
              "Handoff revalidated · no merge submitted",
              await watch.validate(op.head, signal),
            );
        }
      } catch (error) {
        return {
          ...result("Babysit operation not completed", undefined),
          content: [
            {
              type: "text",
              text:
                error instanceof Error
                  ? compact(error.message, 400)
                  : "Babysit operation failed.",
            },
          ],
          isError: true,
        };
      }
    },
  });
}
