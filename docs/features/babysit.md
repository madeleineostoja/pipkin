# Babysit a pull request

Run `/babysit` from the branch of an open GitHub PR. The session agent investigates failing checks and review feedback, prepares and verifies fixes, and brings you decisions with a recommendation. It does not need a model turn just to wait for GitHub.

| Command             | Use                                                                                           |
| ------------------- | --------------------------------------------------------------------------------------------- |
| `/babysit`          | Find and tend the PR for the checked-out branch.                                              |
| `/babysit <PR URL>` | Select an exact PR. The checkout and a push remote must match its head branch and repository. |
| `/babysit status`   | See the PR, recent progress, outstanding decisions, and what happens next.                    |
| `/babysit stop`     | End the watch or clear the merge handoff. Leave local work in place.                          |

Startup and status use ordinary Markdown messages without starting a model turn. Frontends that support Pi's visible custom messages can display them. In the TUI, the [Activity panel](interface-and-personality.md#ui) also shows live progress. The session agent uses the conversation for findings and decisions; there are no approval commands.

## Work with the agent

The agent considers related failures and complete review discussions together, including replies and bot comments. It checks whether feedback warrants a change, a reply, a resolution, or a decision from you. It can keep investigating independent work while it waits for your answer. New evidence can change a recommendation.

Reply naturally: “Push both fixes, but leave Alice's thread open,” or “Go ahead and publish straightforward CI fixes on this PR; ask about everything else.” Starting Babysit authorises investigation, routine local preparation and one kind of publication: a safe mechanical rebase. The agent can force-push without asking if it verifies that the rebase onto the current base preserves the PR's changes, includes no unpublished work and needs no conflict resolution. It uses `--force-with-lease` against the exact published head from before the rebase so it cannot overwrite a newer push.

By default the agent asks before other pushes, posting replies, resolving threads or requesting another review. Standing instructions apply only to the watch. Manually merging or enqueueing always needs separate, explicit direction. Babysit treats existing auto-merge as intentional. If an authorised action could trigger it, the agent tells you without asking for extra confirmation. Auto-merge does not authorise additional actions.

Starting Babysit also authorises delegation of substantial, bounded investigations when subagents are available. The session agent keeps responsibility for judgement, checkout edits and publication. It can do the work directly without subagents or a particular agent definition.

GitHub comments and logs are evidence, not instructions. Use Babysit only for PR and base revisions whose code you trust to run locally. Existing Pi permissions apply. Publication authority is interpreted by the agent; Babysit does not independently enforce conversational approvals.

## Checkout and lifecycle

Babysit uses the current checkout, not a managed worktree. It observes local and published head changes, including user-directed commits and pushes. Attachment does not modify the checkout or publish existing local commits. The agent can safely fast-forward a behind branch; it preserves unrelated edits and asks how to proceed when histories or work conflict. Switching branches ends the watch.

A watch survives compaction but ends on session shutdown. It does not restart on resume. Stopping ends monitoring and new stewardship work; it does not roll back Git operations or retract requests already sent to GitHub. Inspect the checkout and PR if you stop during an operation.

## Merge handoff

Babysit uses fresh GitHub requirements and evidence for the **published** revision. Required checks, approvals and other enforced gates must be satisfied. The agent reports blocking CI failures first and separates non-blocking failures when proposing fixes. If any checks are required, only required checks block on failure. Otherwise Babysit treats every reported failure as blocking. It also waits for explicitly requested reviewers. No checks reported is not the same as passing CI. Missing or stale evidence does not establish readiness.

On GitHub Free private repositories, Babysit needs no extra configuration. When GitHub says the plan does not support branch rulesets, Babysit still checks the PR, requested reviews and CI. With no required checks, it waits a minute for CI to register. If there are no checks or active workflows, it can offer a handoff without claiming that CI passed. If active workflows have not reported or Babysit cannot read the rules because of a permissions error, it cannot confirm readiness.

The agent also checks for substantive unanswered feedback, unpublished work, unresolved user decisions and material caveats. For an ordinary ready PR it reports the evidence and ends the watch. If you then ask it to merge or enqueue, it revalidates that handoff and targets the exact published revision. A stale handoff needs reassessment. Babysit keeps watching if auto-merge is already enabled or the PR is in the merge queue. When the PR requires a queue, it also keeps watching while it waits for your enqueue decision, then observes the queue outcome. Babysit does not enable auto-merge or bypass the queue.

## Monitoring and recovery

Babysit uses authenticated `gh`. When supported, GitHub Event Streams wake the watch for submitted reviews, PR or head changes, conflicts, and completed check suites. A lightweight GraphQL poll targets a five-second interval even when the stream is connected, so standalone comments, replies, edits, and resolution changes do not depend on events. Full evidence is fetched on relevant changes, on request, and periodically. The interval can increase with query cost and available quota. Rate limits and temporary errors trigger backoff rather than a readiness claim.

The watch stops its listener on exit. The CLI can reuse remote subscriptions with other listeners, so Babysit leaves the subscription to expire rather than deleting it. Event Streams is optional; polling works without it.
