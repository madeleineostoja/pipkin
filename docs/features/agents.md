# Agents

Pipkin provides repository-preserving **Explore** for multi-step codebase discovery and **Review** for independent assessment of a concrete artifact, not implementation workers. Use a separate context when it helps ownership, not merely because the primary session is long. Use LSP for one known-symbol question and ordinary reads for a couple of obvious files. Children do not inherit the parent conversation: supply a self-contained prompt with the objective, scope, relevant context and artifact paths, and expected output.

## Role instructions

To add instructions to a subagent’s system prompt, add a Markdown file at the corresponding path in the selected Pi agent directory:

| Role    | Runtime path                               |
| ------- | ------------------------------------------ |
| Explore | `<getAgentDir()>/pipkin/agents/explore.md` |
| Review  | `<getAgentDir()>/pipkin/agents/review.md`  |

Pipkin appends the nonempty UTF-8 file when each child starts. If the file is absent, blank, or cannot be read as UTF-8, the child starts without role-specific instructions. The common inspection rules still apply. A new child sees file edits; existing children keep their starting instructions. The files do not define tools or choose models.

## Start, recover, then join

The six public tools use the `agents` namespace. [Native discovery](../configuration.md#native-discovery) owns direct/deferred exposure and setup:

| Tool            | Purpose                                                                                                                                   |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `agent_start`   | Start `type:"Explore"` or `type:"Review"` with a complete `prompt` and optional safe `description`, exact `model`, or `thinking` override |
| `agent_list`    | Recover public session-owned IDs, newest first; optional `offset` (default 0) and `limit` (default 25, 1..25)                             |
| `agent_inspect` | Immediate snapshot; optional `includeProgress` (default false)                                                                            |
| `agent_wait`    | Join an `id` through cleanup; optional positive finite `timeoutSeconds` and `includeProgress`                                             |
| `agent_steer`   | Send an `id` a nonempty `message`; report Pi's actual `queued` or `handled` delivery                                                      |
| `agent_stop`    | Cancel an owned `id` and join cleanup                                                                                                     |

For example, start with `agent_start`:

```json
{
  "type": "Explore",
  "prompt": "Trace how review policy reaches publication. Cite relevant files and tests.",
  "description": "Map review policy"
}
```

Continue independent work, then call `agent_wait({id:"explore-1"})` when the result becomes a dependency. An immediate join is appropriate when nothing else can proceed. Use inspection deliberately, not polling.

Accepted jobs belong to the session, not the initiating script. If a codemode script starts a job and then throws without printing its ID, `agent_list` recovers it without repeating the work. Lists and snapshots never return prompts, raw tool output, nested workers, or another session's IDs. An omitted description uses a role label, not a prompt excerpt. Pagination filters ownership before slicing and returns `nextOffset` only when more owned records exist.

Results carry `ok`, an `agent` snapshot (ID, role, safe description, state, known timing, and `cleanup:"pending"|"complete"`), and relevant operation data. Final success returns `result:{text,truncated}` only after cleanup; text uses Pi's existing default byte/line bounds. Requested `progress:{text,truncated,partial:true}` is untrusted partial work, not a final answer. Its truncation flag includes clipped assistant excerpts, omitted records, and section limits. Failed or stopped jobs return `ok:false` with their snapshot and requested progress. Completed agents remain final-result only.

Errors use `not_found`, `invalid_arguments`, `unavailable`, `cancelled`, `agent_failed`, or `stopped`. Missing and unowned IDs have the same `not_found` result. These schema-bearing errors are inspectable data in codemode, not necessarily thrown exceptions.

## Waiting, steering, and lifetime

Wait timeout returns `ok:true,waitOutcome:"timed_out"` and leaves the child running. Cancellation returns `ok:false,waitOutcome:"cancelled"` and cancels only the waiter. Omitted timeout waits until settlement or cancellation; the finite timeout maximum is 2,147,483.647 seconds. A later wait retrieves the same retained result without rerunning work.

Stop initiates cancellation and joins actual cleanup. If the caller aborts while cleanup is pending, the snapshot reports `state:"stopping",cleanup:"pending"`, not fabricated terminal cleanup. Use `agent_wait` subsequently to observe settlement. Session replacement/shutdown stops and settles owned agents; ordinary script completion or failure does not.

`queued` steering enters after the child's current assistant turn finishes its tools. `handled` means a child extension consumed the message; neither claims immediate model execution. Unknown or settled jobs cannot be steered.

## `/agents`

The dashboard presents one scannable roster with status glyphs, hierarchy, current description, and elapsed time. Live agent groups appear before retained history without separate section headings. Selecting an agent opens a landing page with status, elapsed time, available context and cost, and a bounded failure reason when relevant. From there you can view Activity, view a completed Result, stop running work directly, or return to the roster.

Activity is a full-width chronological timeline: assistant prose is rendered as Markdown; tool calls are compact summaries with bounded arguments and status; steering is quoted; and retry and compaction events remain visible. It never replays complete tool output. Steerable agents have an inline bordered guidance editor beneath the timeline: type normally, use Enter to send and Shift+Enter for a new line; arrows scroll the timeline. Escape returns to the landing page.

A completed agent’s Result is a separate scrollable Markdown page containing its complete final result. Activity deliberately excludes that final result. Public failures are notified once and remain inspectable while the parent session lives.

The shared live Activity projection removes settled rows immediately. It keeps descriptions and elapsed time visible when collapsed; nested exploration and context/usage/cost appear on expansion. See the [Activity presentation contract](interface-and-personality.md#ui) for limits and ownership exclusions.

Children do not appear in `/resume`. Eligible settled top-level runs include an optional `historyReference` for read-only investigation archives. [Project History](history.md#child-investigations) owns archive eligibility, retrieval, and cleanup.

When a worker settles, including on failure or stop, Pipkin records its available model usage on the parent session’s active branch. Public agents and nested Explore each contribute their own usage once. The footer and Pi’s `/session` include these records without adding worker messages to the parent transcript or model context. Tool and summary usage with no model attribution appears as `pipkin/unattributed`.

## Worker capabilities and restrictions

Workers load the full ordered bundle and inherit native codemode and tool search only when active in the parent. Each child has its own event bus, Headless Browser, Processes, and Context output scope. A child can list/read its own captures, not sibling or parent captures.

The SDK allowlist filters the actual callable catalogue, including deferred and late registrations. Children inherit the parent’s callable tools at start, minus direct `edit` and `write`, the six public agent controls, the History tools, and `papercut_close`. Explore and Review can record qualifying incidental friction through `papercut_record`.

Review also receives the private synchronous `explore({question,breadth?})` tool. It uses the low preset and accepts `quick`, `medium` (default), or `very thorough`. Explore cannot delegate recursively. The nested call returns bounded research text and terminal status. If it fails or stops, any partial progress is explicitly marked; parent cancellation and sustained inactivity stop the nested child.

### Native MCP

At launch, both roles inherit all native MCP tools and resource operations callable by the parent, with their native exposure. Each call uses the parent’s current native tool binding, including its effective enabled, hidden, and project-trust settings. A child does not reconnect servers or load its own MCP configuration. If a server is still connecting in the parent, check `/mcp` there and start a new worker when it is ready. Children do not have their own `/mcp` command.

**This is not remote read-only enforcement.** Pipkin does not filter out write-capable MCP tools. The common worker instructions authorize inspection only: return findings to the parent rather than modifying an issue, thread, or other external service.

## Filesystem and models

Public agents share the invoking filesystem, not an isolated Git worktree. Keep the reviewed candidate stable until Review settles.

Enabled macOS Sandbox children snapshot repository-read-only mode at creation: source/Git writes are denied while supported temporary/cache/dependency runtime writes remain available to Bash. Later `/sandbox` changes affect future children only. Linux remains instruction-only; this is trusted-agent accidental-write protection, not hostile-code isolation. [Safety](safety.md) owns enforcement details and Readonly's unchanged confirmation workflow.

| Role                                  | Preset |
| ------------------------------------- | ------ |
| Explore, including nested exploration | `low`  |
| Review                                | `high` |

Known exact public overrides apply to one invocation only. Virtual selections use Pi's supported runtime dispatch without an additional router or selector-specific limits. See [Configuration](../configuration.md#model-presets).

Pipkin does not provide arbitrary delegation, recursive Explore, arbitrary custom roles, persistent child memory, a public dependency scheduler, or public worktree creation.
