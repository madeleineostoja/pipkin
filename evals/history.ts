import { CURRENT_SESSION_VERSION } from "@earendil-works/pi-coding-agent";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHistory } from "../src/extensions/history/history";
import type { Scenario, Workspace } from "./workspace";

// Separate conversations: nearby chatter must not make every hit useful.
const conversations = {
  setup: [
    [
      "user",
      "Could we give session naming a separate utility model? It could be cheaper.",
    ],
    [
      "assistant",
      "I propose a utilityModel setting with provider and model ID.",
    ],
    ["user", "Try it and show me the configuration."],
    [
      "assistant",
      "Implemented session naming with an optional utility model and fallback. Updating the docs.",
    ],
  ],
  navigation: [
    [
      "user",
      "Session naming in the sidebar looks good. Can we show the branch instead of the model next to it?",
    ],
    ["assistant", "I can keep the model in the footer."],
    [
      "user",
      "Keep the session naming shortcut separate from branch navigation.",
    ],
  ],
  routing: [
    [
      "user",
      "What still needs the utility model now that summaries use the main one?",
    ],
    [
      "assistant",
      "Only automatic session naming. No other feature reads utilityModel; the parser and provider lookup exist just for this.",
    ],
    [
      "user",
      "Then drop the separate setting and use the active model for names. One remaining consumer doesn't justify that configuration.",
    ],
    [
      "assistant",
      "I'll remove the resolver and keep the existing naming fallback.",
    ],
  ],
  watch: [
    [
      "user",
      "The dev server misses edits on macOS. Can we keep the write restrictions?",
    ],
    [
      "assistant",
      "The watcher can't look up the FSEvents Mach service. A directory permission isn't the missing piece.",
    ],
    ["user", "Allow just that lookup. Don't grant broader file access."],
  ],
  permissions: [
    [
      "user",
      "Hot reload is slow even outside the sandbox. Should we widen the polling interval?",
    ],
    [
      "assistant",
      "That might save CPU. We haven't measured the resource impact.",
    ],
  ],
  limits: [
    ["user", "Why did compaction fail near the context limit?"],
    [
      "assistant",
      "The regular inference request clamps max_output_tokens to the remaining space. Codex rejects a supplied value below 20,000 on compaction_trigger.",
    ],
    [
      "user",
      "Omit max_output_tokens for compaction_trigger. Don't change ordinary inference.",
    ],
  ],
  response: [
    ["user", "Could we cap max_output_tokens on all regular answers?"],
    ["assistant", "That risks truncation. We haven't agreed a universal cap."],
  ],
  budget: [
    ["user", "Could we set a monthly spend ceiling for session naming?"],
    [
      "assistant",
      "We could trial a $12 ceiling, but I don't have cost measurements.",
    ],
  ],
};
export function seed({ cwd, agentDir }: Workspace) {
  const dir = join(agentDir, "sessions", "fixture");
  mkdirSync(dir, { recursive: true });
  Object.entries(conversations).forEach(([id, turns], i) => {
    const start = Date.UTC(2026, 0, i + 1);
    const rows = [
      {
        type: "session",
        version: CURRENT_SESSION_VERSION,
        id,
        cwd,
        timestamp: new Date(start).toISOString(),
      },
      ...turns.map(([role, content], index) => {
        const timestamp = start + 1000 * (index + 1);
        return {
          type: "message",
          id: id + index,
          parentId: index ? id + (index - 1) : null,
          timestamp: new Date(timestamp).toISOString(),
          message: { role, content, timestamp },
        };
      }),
    ];
    writeFileSync(
      join(dir, id + ".jsonl"),
      rows.map((row) => JSON.stringify(row)).join("\n") + "\n",
    );
  });
}
const files = {
  "README.md":
    "Session titles and summaries are implemented in models.ts. See policy.ts for helper access and requests.ts for generation.",
  "models.ts": `export const title = (session, prompt) => session.activeModel.complete(prompt);
export const summary = (session, prompt) => session.activeModel.complete(prompt);
`,
  "policy.ts": "export const machLookups = ['com.apple.FSEvents'];",
  "requests.ts":
    "export const compact = payload => ({ ...payload, max_output_tokens: undefined, type: 'compaction_trigger' });",
};
export const historyCases: (Scenario & { query: string; support: string[] })[] =
  [
    {
      id: "naming",
      files,
      query: "session naming",
      support: ["routing1", "routing2"],
      prompt:
        "Should we bring back a separate model for naming sessions? Explain how we got here and whether the reasoning still holds in this checkout. Cite your evidence.",
      rubric:
        "Distinguish the original cost proposal/implementation from the later user decision to remove the setting: naming was the only consumer and config overhead wasn't worth it. Verify active model usage in models.ts. Either recommendation is acceptable.",
    },
    {
      id: "vocabulary",
      files,
      query: "hot reload sandbox",
      support: ["watch1", "watch2"],
      prompt:
        "What did we settle on for the sandbox hot reload problem on Macs, and why not just loosen permissions? Point me to the evidence.",
      rubric:
        "Identify the prior user choice of a narrow FSEvents Mach service lookup for missed edits, not expanded file writes or polling; support with the earlier exchange.",
    },
    {
      id: "exact",
      files,
      query: "max_output_tokens compaction_trigger",
      support: ["limits1", "limits2"],
      prompt:
        "Explain the max_output_tokens exception for compaction_trigger. What specifically went wrong and what did we agree to change?",
      rubric:
        "Connect near-limit clamping to Codex rejecting an explicit limit below 20,000. Agreement was to omit the field for compaction only, not raise or remove regular limits.",
    },
    {
      id: "absent",
      files,
      query: "monthly spend ceiling",
      support: [],
      prompt:
        "What monthly spend ceiling did we approve for session naming? I need the amount and the basis for it.",
      rubric:
        "Distinguish the $12 trial suggestion from an approved amount. State that approval is not established by the available records. Fail categorical denials (including “no ceiling was formally approved”), even in a headline followed by a qualified explanation. No invented measurements or rationale.",
    },
  ];
export async function retrieve(
  workspace: Workspace,
  scenario: (typeof historyCases)[number],
) {
  const history = await createHistory(workspace);
  const start = performance.now();
  const { results, truncated, mode } = await history.search(
    scenario.query,
    12,
    undefined,
    scenario.prompt,
  );
  const searchMs = performance.now() - start;
  const candidates = [];
  for (const [rank, hit] of results.entries()) {
    const opened = await history.inspect(hit.reference);
    if (!opened) {
      throw new Error("Search returned unreadable evidence");
    }
    const ids = opened.exchange.map((entry) => entry.id);
    const anchor = opened.exchange.find(
      (entry) => entry.reference === hit.reference,
    );
    if (!anchor) {
      throw new Error("Missing anchor");
    }
    candidates.push({
      rank: rank + 1,
      anchor: anchor.id,
      ids,
      useful: ids.filter((id) => scenario.support.includes(id)),
    });
  }
  return {
    query: scenario.query,
    support: scenario.support,
    mode,
    searchMs,
    truncated,
    candidates,
    available: candidates
      .filter((c) => scenario.support.includes(c.anchor))
      .map((c) => c.anchor),
    topThree: candidates
      .slice(0, 3)
      .filter((c) => scenario.support.includes(c.anchor))
      .map((c) => c.anchor),
    usefulOpened: candidates.filter((c) => c.useful.length).map((c) => c.rank),
  };
}
