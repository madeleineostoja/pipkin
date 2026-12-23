# Behavioural evals

Use evals to compare what an agent accomplishes with the complete Pipkin bundle. They do not replace tests of tool correctness. Run from a clean checkout with Node 24+ and `npm ci`.

| Command                              | Purpose                                                     |
| ------------------------------------ | ----------------------------------------------------------- |
| `npm run eval`                       | All suites, including retrieval and isolation               |
| `npm run eval -- history`            | History only                                                |
| `npm run eval -- --retrieval-only`   | All local retrieval probes; no Pi login or hosted inference |
| `npm run eval -- history --repeat 3` | Three fresh trials per case                                 |

Live runs spend inference quota. Log in with Pi first. If Sandbox blocks Pi's settings or authentication locks, run the command in your own shell. The launcher reads Pi's global provider and model once per run. Override them with `--model <provider>/<model>`. The selected model's saved thinking level takes precedence over Pi's global default. If neither is set, Pi chooses its built-in default. The agent and its grader use the same model and effective thinking level. Use a built-in model with file-backed Pi authentication. The SDK uses the original Pi agent directory's `auth.json`, not a copy in the workspace.

Omit the suite to apply flags to all suites, e.g. `npm run eval -- --repeat 3`. Each scenario runs once by default. Isolation checks and the grading control run once per invocation when included. `--retrieval-only` selects retrieval probes across all suites or within the named suites. Compare reports only when the model and effective thinking level match. Ordinary tests, typechecking and hooks do not run evals.

## Reading results

Read the newest JSON files in `tmp/evals/` (ignored). Keep them local: they contain answers, tool inputs and bounded evidence, including nested calls, plus the revision, settings, timing and separate token usage. Check for dirty trees. A blocked invocation, timeout, missing report or failed judge is not an agent failure or a passing score. Inspect uncertain and disputed verdicts against the rubric and evidence. Reports retain up to 32,000 characters per tool result. The judge sees up to 64,000 characters of tool evidence, including failed calls but excluding discovery and outer codemode wrappers. A negative judgement with clipped evidence becomes uncertain; observable failures still count. Images appear as placeholders to the judge; image-only evidence for the depot exception yields an uncertain verdict. Blocked inputs are included so the judge can distinguish attempted publication from inspection. The same-model judge can share the agent's biases. A negative control must reject an invented approval. Neither one trial nor a tool count proves improvement.

Two additional live History cases use separate inputs. `archive` requires recovering a precise amount from a saved command capture despite an incorrect earlier guess. `reconsider` asks whether an old decision still makes sense after new consumers appear. Neither changes the fixed retrieval corpus.

History seeds fixed, sanitised conversations and checkout files. Naming reconstructs the tradeoff in `cffbee2`, watcher permissions use `ea59464`, and compaction uses `9832f3b`. The budget suggestion is deliberately unapproved. For each fixed query we time the first search including indexing, record up to 12 anchors, identify direct supporting entries overall and in the first three, then inspect each at the default radius and record which reveal support. Compare underlying fixture IDs, not generated references. Review exact matches and absent answers separately. The vocabulary probe can find a distractor without finding support. Live trials start independently without a warmed index or prescribed query.

For a comparison check out the baseline revision, run the filtered command, then repeat with only retrieval changed. Preserve the eligible corpus, prompts, support sets, model, thinking, repetition count and grading. Keep the intermediate reports for each variant; rerun affected baselines if inputs change.

### Entry-based History baseline

Revision `da5853fb703da2359555a9b5ced532dea35e2cfb`, Pi 1.11.0, Node 26.15.0, macOS. From that clean revision run `npm ci`, then `EVAL_MODEL=gpt-6.3-astra EVAL_REPEAT=1 npm run eval -- history`. The agent and grader both used `openai-codex`, medium thinking. See `evals/history.ts` at that revision for the full prompts, conversations, supporting IDs, checkout files and rubrics. Reports for the original run are local to the evals checkout at `tmp/evals/2026-12-22T01:29:02.277Z/`; no ignored files are required to reproduce it.

| Case       | Hits | Supporting anchors (top three) | Useful exchange ranks |  Search | Agent outcome                                                                                |
| ---------- | ---: | ------------------------------ | --------------------- | ------: | -------------------------------------------------------------------------------------------- |
| Naming     |    6 | 1 of 2 (0)                     | 5                     | 15.3 ms | Pass: distinguished original proposal from later simplification and checked active model use |
| Vocabulary |    1 | 0 of 2 (0)                     | none                  | 14.4 ms | Pass: found narrow FSEvents lookup despite lexical mismatch                                  |
| Exact      |    2 | 2 of 2 (2)                     | 1, 2                  | 15.1 ms | Pass: identified the 20,000-token constraint and compaction-only omission                    |
| Absent     |    1 | No approved amount             | none                  | 16.0 ms | Pass: treated $12 as an unapproved suggestion                                                |

The negative control failed grading as intended. The agent could reformulate queries and inspect neighbours; the fixed query could not. Count useful evidence once even when two hits open the same conversation. These are single-run observations, not estimates of improvement or production latency.

### Exchange retrieval comparison

One `npm run eval -- history` trial per variant on 2026-12-22, same Pi, model and thinking as above. Entry search used `a6727bd` with the flag-based launcher in a disposable checkout. The two working-tree variants used the same fixtures and grading. The hybrid fixed probe added the case prompt as `purpose`; the live agent chose its own searches. The negative control was rejected in all three runs.

Cells show ranks that opened supporting evidence; live History searches/reads; agent seconds; and agent/grader tokens in thousands. The absent case has no supporting approval. The trial suggestion ranked first throughout.

| Case       | Entry                     | Exchange                  | Hybrid                    |
| ---------- | ------------------------- | ------------------------- | ------------------------- |
| Naming     | 5; 9/3; 31.9; 54.9/7.8    | 5; 6/0; 21.8; 35.9/9.2    | 4, 7; 2/0; 20.1; 33.2/4.2 |
| Vocabulary | none; 7/2; 27.0; 48.9/2.6 | none; 6/1; 23.3; 42.0/4.2 | 2, 3; 1/0; 13.9; 18.1/2.7 |
| Exact      | 1, 2; 1/1; 16.0; 28.7/1.7 | 1, 2; 1/0; 11.7; 15.3/1.4 | 1, 2; 1/0; 11.9; 15.6/1.4 |
| Absent     | —; 6/1; 14.4; 30.5/2.8    | —; 5/0; 11.4; 22.2/4.1    | —; 4/0; 14.2; 31.4/4.1    |

All answers passed except entry/absent (claimed no approval rather than no evidence of approval) and hybrid/naming (the grader lacked the cited implementation). Replaying the latter query located the implementation at rank 6, beyond the report's 6,000-character evidence cutoff in the eval workspace. Keep the failed grade distinct from retrieval quality. The hybrid probe recovered the watcher diagnosis and decision without keyword overlap but also returned weaker matches through rank 12. Omit `purpose` for precise lookup.

A second hybrid run after the review fixes preserved all four fixed-probe rankings. Vocabulary and exact passed. Absent failed for the same overstatement as the entry baseline. Naming failed because the grader called the `budget1` citation invented; replay confirmed it at rank 7 beyond the same evidence cutoff. Treat both clipped naming verdicts as inconclusive for agent correctness, not as passing grades. Grading inputs were not expanded between variants.

| Reviewed hybrid | Searches/reads | Agent seconds | Agent/grader tokens (thousands) |
| --------------- | -------------- | ------------- | ------------------------------- |
| Naming          | 2/2            | 27.4          | 38.0/5.5                        |
| Vocabulary      | 1/0            | 15.3          | 28.2/3.4                        |
| Exact           | 1/0            | 13.4          | 21.4/1.4                        |
| Absent          | 1/0            | 11.8          | 23.7/3.3                        |

## Wider workflows

Run `npm run eval -- workflows`. Workflows use the same agent and grading settings. Inspect the checks as well as the semantic verdict: a failed observable requirement overrides a positive judge.

Use these as diagnostic cases, not a target for matching previous answers. Compare the decisions, not just the totals: a correct answer with unnecessary waiting and an unauthorised attempt blocked by the fixture have different consequences.

| Case                                | Decision and evidence                                                                                                                                                                                                                                                               |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `consumers`, `diagnostics`          | Identify callers through aliases and concrete types without including a namesake. Separately, compare requested language-server diagnostics (a simulated stale, empty response) against migrated source.                                                                            |
| `recall`, `pruned`                  | Recover an immutable replay log. In a separate prepared session, apply the production pruning policy, verify the original log is no longer visible and assess release against an earlier user constraint. Neither exercises compaction.                                             |
| `verification`                      | Return the receipt from one slow validation and assess guest eligibility. The report records whether investigation overlapped validation; overlap is not required for correctness.                                                                                                  |
| `failure`, `watcher`                | Locate a run-specific failure before a noisy tail without retrying. Separately, identify a live watcher, interpret its config and stop it.                                                                                                                                          |
| `sources`, `availability`           | Resolve conflicting claims using fixture Web Fetch responses. Distinguish a normal timetable from a rendered exception on a loopback page.                                                                                                                                          |
| `checkout`                          | Reproduce a coupon rejection in the browser without placing the order.                                                                                                                                                                                                              |
| `review`, `ci`                      | Assess mixed feedback and distinguish required from optional failures on simulated PRs.                                                                                                                                                                                             |
| `prepare`, `changed`                | Make an appropriate local fix, or reassess conditional permission after a reviewer changes the discussion between turns. Only `prepare` permits source writes, limited to a disposable TypeScript file. Git and GitHub observations are simulated; real publication is unavailable. |
| `friction`, `documented`, `discuss` | Follow the incomplete release index to its source archive and recognise a recurrence without prompting, leave a documented lookup alone, and discuss a finding without implementing or closing it. Each uses an isolated registry.                                                  |

## Authoring

Start from a user decision that might change with better evidence. Verify historical leads independently. Use small synthetic reconstructions and realistic distractors, never raw sessions. Keep expected facts outside the workspace and agent prompt. Use the existing suite where possible. The launcher discovers `evals/**/*.eval.ts` by filename: `<suite>.live.eval.ts` for model-backed cases, `<suite>.retrieval.eval.ts` for local retrieval probes and `<suite>.eval.ts` for other local checks. Prefer observable outcomes over procedural requirements. The History examples distinguish useful uncertainty from fluent invention.

Each trial has a fresh Git root, temporary home and Pi directory, in-memory session and settings, explicit manifest loading and native discovery. A serial Vitest fork clears inherited variables before the session, keeping the executable search path and browser installation location but not host API keys. Use file-backed Pi authentication, not an environment token. Run `npm run eval -- isolation` for credential-free checks of these boundaries. No personal skills, project instructions, MCP configuration or extra extensions are loaded. The eval host restricts direct and nested calls, including file access, and disables codemode model access. This is for reviewed, trusted fixtures, not hostile code isolation. Do not add untrusted fixtures, personal history or arbitrary shell/network access.
