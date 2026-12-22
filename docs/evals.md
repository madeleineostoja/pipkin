# Behavioural evals

Use evals to compare what an agent accomplishes with the complete Pipkin bundle. They do not replace tests of tool correctness. Run from a clean checkout with Node 24+ and `npm ci`.

| Command                                         | Purpose                                         |
| ----------------------------------------------- | ----------------------------------------------- |
| `npm run eval`                                  | All live cases, including retrieval probes      |
| `npm run eval -- history`                       | History only                                    |
| `EVAL_RETRIEVAL_ONLY=1 npm run eval -- history` | Local fixed queries; no model or authentication |
| `EVAL_REPEAT=3 npm run eval -- history`         | Three fresh trials per case                     |

Live runs spend inference quota. Log into `openai-codex` with Pi first. The SDK uses the original Pi agent directory's `auth.json`, not a copy in the workspace. The default agent and independent grading request both use `gpt-6.3-astra` with medium thinking. Set `EVAL_MODEL` to select another available Codex model. Do not compare different models as retrieval variants. Ordinary tests, typechecking and hooks do not run evals.

## Reading results

Read the newest JSON files in `tmp/evals/` (ignored). Keep them local: they contain answers, tool inputs and bounded evidence, including nested calls, plus the revision, settings, timing and separate token usage. Check for dirty trees. A blocked invocation, timeout, missing report or failed judge is not an agent failure or a passing score. Inspect uncertain and disputed verdicts against the rubric and evidence. The same-model judge can share the agent's biases. A negative control must reject an invented approval. Neither one trial nor a tool count proves improvement.

History seeds fixed, sanitised conversations and checkout files. Naming reconstructs the tradeoff in `cffbee2`, watcher permissions use `ea59464`, and compaction uses `9832f3b`. The budget suggestion is deliberately unapproved. For each fixed query we time the first search including indexing, record up to 12 anchors, identify direct supporting entries overall and in the first three, then inspect each at the default radius and record which reveal support. Compare underlying fixture IDs, not generated references. Review exact matches and absent answers separately. The vocabulary probe can find a distractor without finding support. Live trials start independently without a warmed index or prescribed query.

For a comparison check out the baseline revision, run the filtered command, then repeat with only retrieval changed. Preserve the eligible corpus, prompts, support sets, model, thinking, repetition count and grading. Keep the intermediate reports for each variant; rerun affected baselines if inputs change.

## Authoring

Start from a user decision that might change with better evidence. Verify historical leads independently. Use small synthetic reconstructions and realistic distractors, never raw sessions. Keep expected facts outside the workspace and agent prompt. Add a scenario in `evals/`, use the existing suite and prefer observable outcomes over procedural requirements. The History examples distinguish useful uncertainty from fluent invention.

Each trial has a fresh Git root, temporary Pi directory, in-memory session and settings, explicit manifest loading and native discovery. No personal skills, project instructions, MCP configuration or extra extensions are loaded. The eval host restricts direct and nested calls, including file access, and disables codemode model access. This is for reviewed, trusted fixtures, not hostile code isolation. Do not add untrusted fixtures, personal history or arbitrary shell/network access.
