# Interface and Personality

Pipkin's interface features stay quiet: UI keeps operational state visible, while Personality makes sessions recognizable later.

## UI

The footer presents a width-aware subset of:

- current directory and Git branch;
- selected model and thinking level, plus the latest successful physical response and its recorded thinking level under a virtual selection;
- active-branch cost across model switches;
- prompt-cache hit rate;
- context-window usage; and
- ordered extension status such as Readonly mode, Sandbox mode, or pending Papercuts.

Metrics use recorded usage on the active branch, including assistant responses, tool/model calls, compaction and branch summaries, and standalone usage such as cache warming and [settled subagents](agents.md#agents). Pi's top-level tool usage already includes nested calls; UI counts it once, never reconstructing usage from renderer details or child-call metadata. Recorded total costs are authoritative, including prompt-cache charges and zero-cost responses; UI does not estimate prices from the selected model. Model-attributed subscription-auth usage is excluded from cost, while unattributed tool/summary costs remain included. Cost disappears when the branch contains only subscription usage (or before first usage with a physical subscription model selected).

Cache hit rate appears after cache activity exists. It is the token-weighted branch average: cache-read tokens divided by input plus cache-read plus cache-write tokens across those recorded usage categories, not an average of per-request percentages. Reasoning tokens are already included in output and are not added again. Context usage comes from Pi's runtime, which uses the latest physical response's limits under virtual selection; an unknown window stays unknown. The virtual selector itself is not treated as a physical model with prices or known limits.

The Catppuccin semantic colors and custom footer field placement remain Pipkin-owned. Pi settings do not recreate this layout.

A long Git branch yields to the complete model/cost/cache/context segment before the optional context-window detail is removed. Sandbox, Readonly, and Papercuts publish source-owned `normal`, `warning`, or `error` statuses. Papercuts keeps its open-finding footer count and `/papercuts` browser; its [typed tools](workflow-tools.md#papercuts) do not turn that status into an authorized work queue. Sandbox becomes warning-yellow and shows its active-runtime denial count after a confirmed direct-tool or kernel Bash write denial.

UI also owns the generic bounded Activity view. Processes and Subagents publish source-qualified queued, running, or waiting work but keep ownership of their records, lifecycle, inspectors, cleanup, and terminal delivery; they remove settled work immediately. The full-width pending-work box has no history. Activity excludes prompts, cwd, raw output, hidden runtime objects, and provider payloads.

Collapsed Subagent rows retain their role, description, elapsed time, pending-guidance count, and active nested-exploration count. Expansion reveals nested agents beneath their parent and one compact metrics line (`Context 82k/200k · Usage 140k · $0.12`). Context is current occupancy; usage and estimated API cost are cumulative session values from that agent's snapshot, not a pane-computed sum of parent and child usage. Unknown values are omitted.

Process descriptions and elapsed time remain visible when collapsed. Expansion adds one bounded command line, with terminal controls removed and whitespace collapsed. Commands are not redacted and may contain sensitive arguments; expansion is a presentation choice, not a privacy boundary. Full commands and output remain available through Process inspection.

Activity starts collapsed (unless native tools are already expanded), showing up to four activity rows without preview/detail lines. Click the panel in fullscreen mode to expand or collapse Activity alone. Pi's expand-all action (`Ctrl+O` by default, including remapped bindings) also controls Activity; regular mode uses this keyboard path because the terminal owns mouse input. Expansion reveals details with a body budget sized to keep the panel around half the terminal height. Headers take priority over optional metrics, then detail lines; detail lines are truncated rather than wrapped. An overflow indicator reports omitted visible activities in either view; intentionally hidden nested agents do not count toward collapsed overflow. The local choice survives activity updates and empty periods for the current session, until changed by a click or native expand-all.

UI does not replace Pi's editor, working indicator, selectors, or custom-message presentation.

### Tool presentation

MCP tools, native `codemode`, and native `tool_search` use Pipkin's compact call identities and short result summaries in the interactive transcript and HTML exports. Expanded views delegate to Pi's native renderers when available, including its script highlighting and nested-call presentation; Pipkin does not reformat their arguments or output. Tools without native renderers retain a plain-text fallback, including disconnected MCP history. Expand a tool row with Pi's normal tool-expansion control to inspect details:

| Tool          | Compact view                                                                                                  | Expanded view                                                                                |
| ------------- | ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| MCP tools     | Server/tool identity, bounded argument and text previews, errors, and full-output references when present     | Native arguments and returned text/resource references                                       |
| `codemode`    | Script state, one live elapsed timer, nested-call outcomes and bounded identities, and full-output references | Script, nested-call arguments/statuses/errors/timing/model costs, and returned script output |
| `tool_search` | Query and number of tools loaded, or an error                                                                 | Native presentation when available; otherwise arguments, loaded names, and returned text     |

Codemode's compact view shows a muted `Preparing script…` label while the call is being prepared, then `Running script…` until live progress takes over. One overall elapsed timer starts when codemode execution begins and updates even without nested-call progress; it disappears at settlement, where Pi's reported wall time remains authoritative. The timer measures waiting too, not proof that a tool is progressing. Completed HTML exports never retain the live timer or transient header labels. Compact progress summaries and running tool rows use neutral text; yellow is reserved for summaries containing failed or cancelled calls, while failed tool rows and script errors remain red. Expanded tool content and colors remain native, with one elapsed label above a live expanded script.

Codemode's compact roster shows the most recent eight calls in order: `✓` succeeded (green), `✗` failed (red), `…` running (neutral), and `⊘` cancelled (muted). When earlier calls are omitted, an explicit notice points to expansion; aggregate outcome counts still cover every call.

Selected nested calls add one identity in default grey, bounded to 120 characters, without per-call timers. Only the status icon and tool name receive the outcome colour:

| Nested tools                                                                            | Detail                                                                      |
| --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `read`, `edit`, `write`                                                                 | Target path                                                                 |
| LSP operations                                                                          | Source file, when supplied                                                  |
| `agent_start`, `process_start`                                                          | Description; agent type when its description is unavailable                 |
| Agent/process inspect, wait, stop; `agent_steer`                                        | Owned task ID                                                               |
| `web_fetch`, `headless_browser_navigate`, `headless_browser_open_tab`                   | HTTP(S) origin and path, omitting credentials, query strings, and fragments |
| Headless Browser operations with a direct snapshot-ref target                           | Snapshot ref, never form values or semantic locator text                    |
| `headless_browser_switch_tab`, `headless_browser_close_tab`; `headless_browser_history` | Tab ID; history action                                                      |

| `papercut_get`, `papercut_record`, `papercut_close` | Finding key |

Details come from Pi's argument preview, which may be truncated before the relevant field. A complete leading string identity survives truncation of later payloads; missing or incomplete identities are omitted rather than guessed. Other calls, including parameterless list/status operations, remain name/status-only. Opaque retained-output handles, commands, prompts, other arguments, detailed errors, and returned output stay expanded-only.

MCP previews are presentation, not inferred domain summaries. A completed codemode script can contain failed or cancelled nested calls; those outcomes remain visible rather than being presented as successful work. Nested calls do not become separate transcript tool rows, and their complete results are not reconstructed from call metadata. Images remain Pi-owned. Interactive expansion uses native call and result views directly. HTML exports never expand call headers, so their expanded results also include the native call view to retain scripts and arguments. Compact previews and fallback text normalize terminal-control sequences; native expanded views retain Pi's own text handling. Original arguments and results are unchanged. When native truncation occurred, use the reported full-output path for the complete text.

UI only selects renderers through Pi's `registerToolRenderer()` hook. It does not replace execution, discovery, MCP transport/authentication, model-facing content, or structured results. Other native tools and feature-owned semantic renderers retain their presentation; common rendering machinery stays in `src/lib/ui/tool-result-renderer.ts`.

## Session naming

Personality gives an unnamed session a short title from up to three early non-empty prompts. It uses the `utility` model preset asynchronously, so naming never delays the main agent turn, and writes Pi's canonical session name for `/resume`, terminal titles, and window titles. Bounded branch, changed-area, recent-commit, and recent-session context can disambiguate the request, but the request remains the title's subject. Evidence from recent sessions may support a compact continuity touch such as `Continue …` or `— again`; incidental Git activity does not.

Personality never replaces a manually assigned or existing ordinary-session name. If the utility model cannot run, it derives a local fallback from the initial prompt. Titles use the first non-empty generated line, remove labels and surrounding quotes, and collapse whitespace. Personality asks for concise, complete natural phrases but preserves the canonical generated title rather than imposing a storage-length limit; width-constrained Pi surfaces remain responsible for display fitting. When an automatic title is applied in the TUI, Personality quietly announces it with a small mascot notification.

See [Configuration](../configuration.md#model-presets) for model routing.

## Fresh-session welcome

On an empty fresh TUI startup or `/new`, Personality shows a compact passive identity card with a small kaomoji mascot, a stable varied greeting, and one friendly context signal. Greetings use the optional configured nickname, local time band, and supported continuity; a stable session seed keeps wording fixed across rerenders. The single subline prioritizes changed files, then a recent meaningful session, then the latest commit, and finally a friendly fallback. It deliberately does not repeat repository, branch, model, cost, or other operational UI facts.

The card collects its bounded recent-session and read-only Git context before installing, so it never flashes a provisional card. Missing history or Git information simply falls back gracefully. It disappears on first accepted input or a session-name update, and never appears on reload, resume, or fork.

See [Nickname](../configuration.md#nickname) for configuration.
