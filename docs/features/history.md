# Project History

The main agent can find an earlier decision or investigation without loading old conversations into every prompt. For example, when a test starts failing again, the agent can find a previous review, open the relevant exchange, and read the captured output before checking whether the finding still applies. Reading History never resumes a session or reruns a command.

## Search and evidence

| Model tool       | Use                                                                                                                         |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `history_search` | Find up to 12 matches in saved sessions. Give 1–20 words; all must match the same entry.                                    |
| `history_read`   | Open a match's branch-local exchange. To inspect a linked capture, use the tool-result reference and its `outputReference`. |

Git's common directory identifies a project: linked worktrees share it, while separate clones in different directories do not. History reads Pi's default saved sessions and the active custom session directory, if any. New conversations record the project in the transcript, so History can still find them after a linked worktree is removed. For older sessions, History resolves the saved working directory with Git without rewriting the transcript. It skips an older session if the directory no longer resolves to this project. Unsaved sessions are not indexed.

Search covers user and assistant text, tool calls, and recorded result text. It does not index full separate captures, images, model reasoning, system instructions, or direct History results. Compaction does not hide prior dialogue from History. Branch-local omissions and replacements still apply. In a branched saved session History labels the historical tip, not which branch the user last selected. An entry can match on multiple branches; opening one does not include sibling replies. If the branch or entry changes, search again.

Captures are readable only when linked by a visible tool result and verified by Context against the source and branch. A quoted reference from an unrelated result is not permission. Native forks can read an inherited capture if the original link and its branch ancestry were copied. If a result is omitted or its replacement no longer links the capture, History will not expose the original text through that result. Ordinary `read_output` keeps its [current-branch authorization](context.md#retained-output).

History does not discover transcripts kept separately by delegation extensions or index their custom completion notifications. Record material findings and decisions in the main conversation if they should be searchable later.

## Storage and cleanup

The agent directory stores History data under `pipkin/history/`. Each project has one on-demand SQLite FTS5 index across worktrees. Native session files and Context captures are the evidence; the index is derived and rebuildable. There is no automatic age or size eviction. An index operation holds a short-lived project lease so rebuild cannot remove files during another search. If History reports the index is busy, retry after the other operation finishes.

Use `/history` to show storage use and `/history rebuild` to clear the derived index. The next search rebuilds it without changing the original evidence. To rediscover a custom session directory outside Pi's default storage, search from a session in that directory.

Delete a main session using native Pi. Removing a transcript does not imply that a capture is unused by other branches or forks. See [Context storage and cleanup](context.md#storage-and-cleanup) before removing capture files.
