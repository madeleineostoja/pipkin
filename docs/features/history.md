# History

The main agent can find an earlier decision or investigation without loading old conversations into every prompt. For example, when a test starts failing again, the agent can find a previous review, open the relevant exchange, and read the captured output before checking whether the finding still applies. Reading History never resumes a session or reruns a command.

## Search and evidence

| Model tool       | Use                                                                                                                                                                       |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `history_search` | Find exchanges in saved sessions. Give 1–20 words (up to 256 characters); the default limit is 6 exchanges, maximum 12. Use `scope: "global"` for cross-project research. |
| `history_read`   | Open a match's branch-local exchange. To inspect a linked capture, use the tool-result reference and its `outputReference`.                                               |

Search defaults to `scope: "project"`, which requires a Git worktree. Git's common directory identifies a project: linked worktrees share it, while separate clones in different directories do not. New conversations record the project in the transcript, so History can still find them after a linked worktree is removed. For older sessions, History resolves the saved working directory with Git without rewriting the transcript. If the directory no longer resolves to this project, the session is excluded from project search.

Use `scope: "global"` when the question spans projects, for example to find past uses of a shared skill. Global search works outside Git and can find sessions even when their recorded working directory is gone. Both scopes discover Pi's default saved sessions and the active custom session directory, if any. Previously indexed custom sessions remain discoverable while their source files exist. Unsaved sessions are not indexed. The search response reports the scope used. Pass any returned reference to `history_read` unchanged; it carries the scope, including for follow-up entries and captures.

For precise symbols or errors, use `query` alone. For a decision you remember in different words, add a nonblank `purpose` (up to 512 characters), for example `{ query: "utility model", purpose: "Why did we switch to the active model for naming?" }`. This searches dialogue by meaning independently of the keywords and combines the two rankings by reciprocal rank fusion. A semantic match can share no words with the query. Similarity is not evidence of agreement: check the speakers, dates and originals. If a search finds no approval, report that limitation rather than concluding nobody approved it.

The response reports `lexical`, `hybrid`, or `lexical_fallback`. Fallback means semantic search was unavailable or the dialogue changed during inference. Only the keyword search ran to completion; retry before concluding there's no matching conversation.

An exchange starts with a visible user contribution and includes the work up to the next one. Leading technical evidence is searchable too. Lexical search requires all words in the exchange's dialogue or in one technical entry. Punctuation separates words. A single dialogue entry ranks before a match across speakers, then recorded results and tool calls. Repeated matches in one exchange use one slot. Identical exchanges shared across branch tips in a session appear once.

Search returns a match excerpt and short dialogue excerpts with individual references. For a `discussion` or `semantic` match, the excerpt quotes only the opening speaker. Check the separate dialogue excerpts and open the exchange for other speakers. By default, read shows up to seven entries including the referenced entry, opening and closing dialogue, and nearby context such as the next correction. `adjacent` marks entries outside the exchange; `omitted` counts skipped entries within it. For a contiguous window, pass `selection: { type: "exchange", radius: 3 }` (0–3 entries on each side). Follow an entry's reference to move the window. Reads show up to 2,400 bytes per entry; search indexes up to 12 KiB per entry and separates assistant prose from tool calls.

Search excludes direct History operations and codemode calls and results identified as History-only by native nested call metadata. Mixed scripts remain searchable. It does not index full separate captures, images, model reasoning, system instructions, or direct History results. Compaction does not hide prior dialogue from History. Branch-local omissions and replacements still apply. In a branched saved session History labels the historical tip, not which branch the user last selected. An entry can match on multiple branches; opening one does not include sibling replies. If the branch or entry changes, search again.

Captures are readable only when linked by a visible tool result and verified by Context against the source and branch. A quoted reference from an unrelated result is not permission. Native forks can read an inherited capture if the original link and its branch ancestry were copied. If a result is omitted or its replacement no longer links the capture, History will not expose the original text through that result. Ordinary `read_output` keeps its [current-branch authorization](context.md#retained-output).

History does not discover transcripts kept separately by delegation extensions or index their custom completion notifications. Record material findings and decisions in the main conversation if they should be searchable later.

## Storage and cleanup

History builds one shared SQLite FTS5 index on demand at `<getAgentDir()>/pipkin/history/global/`. The first search indexes discoverable transcripts; later searches refresh changed files. Project searches filter the shared index before returning or scoring candidates. Keyword relevance uses corpus-wide statistics. Native session files and Context captures are the evidence; the index is derived and rebuildable. There is no automatic age or size eviction. Both scopes wait up to 30 seconds to acquire the same index lease. If the wait times out, retry after the other operation finishes.

Keyword searches never load the embedding model. A purpose loads the bundled local `@yarflam/potion-base-8m` model on demand. It embeds only dialogue (up to the first and last 2,048 characters of longer exchanges), not commands, result blocks or capture files. No text is sent to a provider for retrieval. The index reuses a 1 KiB vector per distinct input plus SQLite overhead. Refresh removes unused or incompatible vectors; SQLite can reuse freed pages without shrinking the file. Inference runs outside the lease.

To recover a damaged index, stop Pi sessions using the agent directory and remove `<getAgentDir()>/pipkin/history/global/`. The next search rebuilds it without changing the original evidence. To rediscover a custom session directory outside Pi's default storage, search from a session in that directory. Older per-project index directories named by project hash are no longer used and can be removed.

Delete a main session using native Pi. Removing a transcript does not imply that a capture is unused by other branches or forks. See [Context storage and cleanup](context.md#storage-and-cleanup) before removing capture files.
