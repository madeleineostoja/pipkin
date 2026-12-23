# Context

Long sessions accumulate tool output that is no longer useful verbatim. Context replaces eligible output with stable, reasoned stubs while preserving original transcript results for `read_output`. Context also owns immutable execution evidence, independent of outer script results.

## Compaction

Pi performs ordinary textual compaction with the current session model, whether triggered manually, with instructions, by threshold, or by overflow recovery. Pipkin does not override Pi's summary model or algorithm.

An uninstructed compaction can instead use an opaque server checkpoint only for the exact OpenAI Codex OAuth surface: provider `openai-codex`, API `openai-codex-responses`, the `https://chatgpt.com/backend-api/codex/responses` endpoint, and the same Codex model and ChatGPT account that created it. The protocol identity is `pipkin-codex-compaction-trigger-v1`; the normalized endpoint must match exactly. Native requests use a dedicated HTTP/SSE trigger, `store:false`, preserve configured `x-codex-beta-features` tokens, and add `remote_compaction_v2`. Context omits `max_output_tokens` only on checkpoint requests because Pi can lower the ordinary response limit below the 20,000 tokens Codex requires when a trigger specifies a limit. The transcript shows a stable marker, not a readable summary. On the next ordinary request Context validates the persisted checkpoint and replaces only its marker-and-kept-tail provider segment immediately before dispatch.

These checkpoints are not portable. A different provider, model, endpoint, API-key authentication, or ChatGPT account cannot continue one. Return to the original compatible Codex OAuth model/account to recover. Context warns and aborts the active turn through Pi when a persisted native checkpoint is malformed, incompatible, or cannot be uniquely replayed, rather than silently continuing without its authoritative context. Cancellation follows Pi's provider transport; it is not a guarantee that an already-started request or WebSocket send never reaches the server. It also cancels instructed compaction after native authority exists instead of converting opaque context into a lossy text summary. User cancellation launches no fallback. If initial native checkpoint creation fails while readable history still exists, Context records a durable warning and yields to Pi's active-model compaction. Failures after native authority exists still cancel compaction because a textual summary cannot safely reconstruct the opaque context; those entries render as errors.

For a rejected native HTTP request, the transcript shows the fallback or cancellation and a short reason, such as `context length exceeded (400)`. Context recognizes only allowlisted error codes or types. If the provider gives no recognized reason, the warning stays generic. Context reads at most 8 KiB of the error body for classification and stops waiting after one second.

For diagnosis, look for `pipkin.context.compaction-failure.v1` entries in the session JSONL, not a separate log. Native failure entries record the trigger, outcome, Pi's pre-compaction token estimate, and model ID and context window when available. For HTTP rejections they also record the status, recognized provider code or type if available, UTF-8 request body size in bytes, and input item count including the trigger. The estimate is not a provider measurement of that request.

When Pi reports a failed or aborted compaction, a separate terminal entry records the trigger, whether an extension supplied the summary, and whether success would have retried the interrupted turn. Failure entries stay outside model context and never include raw provider errors, payloads, credentials, or account data.

Replay warnings include a bounded reason: unavailable authentication or Codex route, incompatible model/account, changed lineage, unsupported runtime projection, payload-capture failure, or a changed/ambiguous input segment. They never include raw errors or payloads. The checkpoint remains authoritative after an abort, so retrying unchanged or reloading does not repair a persistent mismatch. Restore the original compatible Codex model/account when applicable; otherwise use `/tree` or `/fork` to continue from before the native checkpoint **without summarizing the abandoned branch**. Keep the original branch for diagnosis rather than deleting its checkpoint or bypassing replay validation.

Context captures the active canonical session projection, including native omission edits. Codex models that preserve mid-conversation system messages retain canonical prompt and tool transitions, including checkpoint-era declarations during replay. Collapsing routes instead use Pi's effective runtime prompt and current tools. A preserving model whose runtime prompt differs from the canonical prompt uses textual compaction before native authority exists; an existing checkpoint still fails closed on that unsupported projection. Public Codex `streamSimple` captures the expected SSE payload through `onPayload` and stops before any network request; authentication, headers and endpoint overrides come from Pi's model registry. It preserves the provider's opaque compaction item, including additional provider fields, with real user continuations in their original order. It adds no transcript-string limits, artifact-size caps, continuation-count truncation, or separate compaction deadline; provider context limits and Pi cancellation still apply. Validation covers recognizable checkpoint metadata, route compatibility, branch lineage, a completed compaction artifact, and a unique replay target—not local-file tamper detection.

Context stores checkpoint metadata append-only with Pi's normal compaction entry. Reload, resume, and a fork containing that entry reconstruct its authority; a fork before it has none. Replay derives the exact marker-and-kept-tail segment from the canonical projection at the checkpoint entry. Only one uniquely matching provider-input segment is replaced. Leading instructions and tool declarations, later turns, and the current reasoning configuration remain outside the replacement. Checkpoint-era content changes or omissions that invalidate this segment abort replay instead of discarding native edits. Automatic pruning protects that opaque replay segment and can prune later output. `read_output` continues to retrieve authorized original results across textual and native compaction.

Fixture tests cover no-network payload capture, strict route identity, continuation/artifact preservation, canonical omission/replacement replay, resume/fork, and safe initial fallback versus authoritative refusal. A Pi-runtime integration test covers native creation and subsequent serialized requests with canonical system transitions. They do not prove the private remote trigger is currently available. No live provider smoke was performed; that requires separate operator authorization and disposable synthetic context.

## Pruning behavior

A tool result appears in full when produced. At `turn_end` or `agent_before_settle`, Context may propose native content-replacement `context_edit` drafts for successful output that is:

- stale after later user entries;
- superseded by a later edit or write;
- duplicated or covered by a later read; or
- low-risk Bash output already consumed by the assistant.

Every candidate must have been demonstrably consumed by a later completed assistant request. A preceding tool-call message, tool completion, or a failed/aborted response does not establish consumption. In particular, fresh output present at `turn_end` stays full for its first exposure. A competing native replacement is fresh at its edit: older assistant/user entries establish neither consumption nor staleness of its new content. Errors are never eligible.

Drafts target the canonical projection's source entry IDs and replace only content. Pi owns boundary validation, persistence and canonical application; Context returns no separate local message overlay. Validation rejection keeps original content and Context gives a bounded warning when non-acceptance is observed at the next boundary. **Disk-write failure is an unresolved Pi 0.99.1 integration limit:** native boundary drafts append individually and update in-memory history before persistence, so a failed batch can leave canonical stubs or a warm milestone applied and suppress Context's warning. Pi exposes no public atomic batch/rollback API; the required persistence-failure guarantee is not met. Context does not use private rollback or a parallel projection to conceal this. Native competing omissions/replacements are respected, and already-stubbed results are not edited repeatedly. Original raw results and usage remain unchanged and retrievable after compaction.

Each stub names the reason and source call:

```text
[read result elided: covered by a later read of PATH at user entry 8. Call read_output({reference:"transcript:v1:OPAQUE_ID"}) to retrieve.]
```

| Opportunity  | Selection rule                                                                                                                       |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| Known-cold   | An actual supported boundary before a request warms a real model-transition/compaction prefix; at least 8,000 estimated tokens saved |
| Warm-cache   | Eight user entries since the last warm milestone; at least 32,000 savings and suffix damage/savings <= 1.5                           |
| Changed tail | Suffix damage <= 2,000 estimated tokens                                                                                              |

An ordinary stale result first needs four later user entries and at least 256 estimated tokens. Edits take effect for future requests at supported boundaries, not the former private pre-request timing. A cold opportunity already missed by a warming request is skipped, never carried forward as a stale cold flag. Context never forces another model turn solely to prune. Context does not measure context pressure, trigger compaction, alter compaction settings, or decide when Pi compacts.

## Pruning milestones

Each accepted batch includes a quiet Context-owned milestone with only kind, count, estimated savings and a bounded reason breakdown, for example:

```text
Context pruned: ~18k tokens (6 results)
```

Expanding it shows the reason breakdown. These custom entries stay outside model context. Resume/fork restores warm-policy counters from active-branch milestones; native edits alone own the visible stubs.

## Retained output

Use an `outputRef` returned by Bash or Process inspection/wait/stop directly with `read_output`. Use `output_list` when the reference is missing, including calls made by a script that later threw. It lists only authorized bounded metadata, newest first with stable reference ties. Pagination uses `offset` (default 0) and `limit` (default 25, 1..25); counts and `nextOffset` describe authorized records only. Pruning stubs instead identify original transcript entries with a distinct opaque reference. Both authorization and transcript resolution verify the immutable raw source entry fingerprint, not just its session-local short ID. Copied entries remain accessible in genuine forks even without the origin session file; colliding IDs in unrelated history grant no access. Neither reference is a filesystem path.

| `read_output` input                                        | Effect                                    |
| ---------------------------------------------------------- | ----------------------------------------- |
| `{reference:"REFERENCE"}`                                  | Return bounded original text/image blocks |
| `{reference:"REFERENCE",selector:{lines:"40-80"}}`         | Positive 1-based line or inclusive range  |
| `{reference:"REFERENCE",selector:{tailLines:80}}`          | Newest 1..200 lines                       |
| `{reference:"REFERENCE",selector:{find:"AssertionError"}}` | Case-insensitive literal search           |

Selectors are mutually exclusive and require one textual source. A trimmed search literal is 1..256 UTF-8 bytes; search selects at most ten ordered matches with three context lines and reports omissions. No-match succeeds; invalid/empty slices and mixed/image selections fail. Text responses retain native byte/line bounds. Images remain native blocks in direct and structured content (up to 10 MiB, 4,096×12,000); codemode scripts forward them explicitly with `image(block)`. Successful retrieval is `ok:true` even when the source execution failed. `not_found` does not distinguish missing from unauthorized evidence; selection failures use `invalid_arguments`.

Authorization follows raw active-branch ancestry, not the compacted model projection. Resume, compaction, and forks containing the source anchor retain access; siblings and forks before it do not. Admission reserves origin session/file/branch and call identity before dispatch, so late settlement cannot attach to a switched session. A genuinely entryless capture is accessible only through its exact scope while still entryless. In-memory sessions and workers receive unique ephemeral scopes. A worker’s scope does not grant the parent access to its records.

### Execution presentation

`bash` defaults to `presentation:"output"`. Choose `presentation:"status"` when exit status alone suffices; it suppresses only successful logs in both direct and structured output. Failures retain diagnostics, `isError:true`, actual known exit/signal, ISO timing, and `completed`, `failed`, `cancelled`, or `timed_out` state. `execution_failed`, `cancelled`, and `timed_out` identify command failures. Invalid arguments or blocked calls dispatch no process.

Retention is separate from execution: `retention:"retained"` includes `outputRef` only after immutable persistence; `retention:"failed"` reports `persistence_failed`, no reference, and available output with the true execution state. Bash and Process snapshots each retain up to the last 1 MiB of output independently of their smaller display limits. A truncated display does not necessarily mean the capture lost data. For Process snapshot behaviour, see [Workflow tools](workflow-tools.md#managed-processes). Reading an earlier snapshot never observes newer output or reruns work. Former recall/outcome aliases and translation of old outcome IDs are not supported; raw historical transcripts remain intact.

### Storage and cleanup

Persisted sessions store version-1 sidecars under `<agent-directory>/pipkin/outputs/` (normally `~/.pi/agent/pipkin/outputs/`). Context uses generated scope/record names, exclusive atomic immutable writes, 0700 directories and 0600 files. Each record permits at most 1 MiB decoded text and 16 KiB metadata; encoded reads are capped at 8 MiB before parsing. Records contain bounded execution provenance/state, output completeness/drop information, and command/cwd previews with explicit truncation flags—not environments or arbitrary tool details.

Durable captures survive ordinary shutdown. There is no background GC, quota eviction, or historical migration. Operators may explicitly remove sidecars when they no longer need the evidence, but must account for surviving forks: deleting an origin session file does not prove its evidence is unused. Orphaned records may remain; their presence alone grants no retrieval authority.

Ephemeral captures have no resume promise. Context closes new admission at shutdown without awaiting later producer handlers. Issued handles can still flush. Released ephemeral directories are removed after their last capture settles.
