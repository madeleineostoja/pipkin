import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
  toolCallRenderer,
  toolResultRenderer,
} from "#lib/ui/tool-result-renderer";
import type { Babysit } from "./watch";

const id = (description: string) =>
  Type.String({ minLength: 1, maxLength: 260, description });
const summary = (description: string) =>
  Type.String({ minLength: 1, maxLength: 500, description });
const paths = (minItems: number) =>
  Type.Array(
    id(
      "Path relative to the watched checkout; name only files that belong to this operation.",
    ),
    {
      minItems,
      maxItems: 40,
      description: "Explicit file list. Unrelated work must not be included.",
    },
  );
const finding = id("Exact finding key returned by the current investigation.");
const handled = (description: string) =>
  Type.Array(finding, { description, maxItems: 12 });
const kind = <T extends string>(name: T, description: string) =>
  Type.Literal(name, { description });
const operation = Type.Union(
  [
    Type.Object({
      kind: kind("reply", "Propose posting a reply as the user."),
      finding,
      body: Type.String({
        minLength: 1,
        maxLength: 3000,
        description: "Exact reply text that would be published after approval.",
      }),
    }),
    Type.Object({
      kind: kind("resolve", "Propose resolving an open inline review thread."),
      finding,
    }),
    Type.Object({
      kind: kind("request-review", "Propose requesting a new review."),
      reviewer: id("Exact GitHub login or owner/team slug to ask for review."),
    }),
  ],
  { description: "One remote review action to show for approval." },
);
const params = Type.Object({
  token: id(
    "Investigation token from Babysit's background message; it expires when the work is superseded or the watch ends.",
  ),
  action: Type.Union(
    [
      Type.Object({
        kind: kind(
          "begin",
          "Validate and read the current investigation before working on it.",
        ),
      }),
      Type.Object({
        kind: kind(
          "progress",
          "Update the current Activity description without sending a chat message.",
        ),
        summary: summary(
          "Specific investigation or verification currently underway.",
        ),
      }),
      Type.Object({
        kind: kind(
          "report",
          "Record verified evidence and which findings need no further work.",
        ),
        summary: summary(
          "What you established, or the concrete remaining blocker.",
        ),
        handled: handled(
          "Findings verified to be informational, invalid, or addressed already on the published PR; exclude unpublished fixes and unresolved feedback.",
        ),
        waitingForUser: Type.Optional(
          Type.Boolean({
            description:
              "Set true only when you will present a concrete decision to the user in chat.",
          }),
        ),
      }),
      Type.Object({
        kind: kind(
          "commit",
          "Commit only the selected Babysit changes locally.",
        ),
        paths: paths(1),
        message: summary("Git commit message for the selected changes."),
      }),
      Type.Object({
        kind: kind(
          "rebase",
          "Start a local rebase onto the inspected base commit for a current conflict or update.",
        ),
      }),
      Type.Object({
        kind: kind(
          "continue-rebase",
          "Continue Babysit's local rebase after resolving the conflict.",
        ),
        paths: paths(0),
      }),
      Type.Object({
        kind: kind(
          "rerun",
          "Request the one allowed failed-job rerun after identifying a transient infrastructure failure.",
        ),
        finding,
      }),
      Type.Object({
        kind: kind(
          "propose-push",
          "Ask the user to publish the exact prepared local commit range.",
        ),
        addressed: handled(
          "Feedback or failures that this commit range addresses, once it is published.",
        ),
        verification: summary(
          "Tests or other verification actually performed and their results; say what was not verified.",
        ),
      }),
      Type.Object({
        kind: kind(
          "propose-review",
          "Ask the user to authorize one exact review action.",
        ),
        action: operation,
      }),
    ],
    {
      description:
        "Current investigation operation; begin first and request approval before any publication.",
    },
  ),
});

const render = toolResultRenderer({
  summary: (result) =>
    (result.details as { text?: string } | undefined)?.text ??
    "Babysit investigation",
});

export function registerWorkTool(pi: ExtensionAPI, watch: Babysit) {
  pi.registerTool({
    name: "babysit_work",
    label: "babysit_work",
    namespace: {
      name: "babysit",
      description: "Investigate and prepare updates for the PR under Babysit.",
    },
    exposure: "deferred",
    description:
      "Work on a current Babysit investigation, record evidence, prepare local Git changes, or ask for a specific publication approval. Requires an investigation token; this tool does not start watches or grant publication authority.",
    parameters: params,
    renderCall: toolCallRenderer({
      name: "babysit_work",
      pending: "Checking the investigation…",
    }),
    renderResult: render,
    async execute(_id, input, signal) {
      try {
        const result = await watch.act(input.token, input.action, signal);
        return {
          content: [{ type: "text", text: result }],
          details: {
            text:
              input.action.kind === "begin"
                ? "Validated current investigation"
                : "Updated investigation",
          },
        };
      } catch (error) {
        return {
          content: [
            {
              type: "text",
              text:
                error instanceof Error
                  ? error.message
                  : "Babysit action failed.",
            },
          ],
          details: { text: "Action not completed" },
          isError: true,
        };
      }
    },
  });
}
