# Babysit a pull request

Run `/babysit` from the branch of an open GitHub PR. Pipkin finds the PR, shows its title, link, branches, current checks and review, and starts tending it. You can also select the exact PR with `/babysit <PR URL>`. The checked-out branch and its push repository must match the PR head. Babysit does not create PRs or switch branches.

Keep the Pi session open and leave unrelated work for another checkout. You can keep chatting while the watch waits. If the branch or its head changes outside the watch, Babysit stops rather than reset, stash, or overwrite anything. Uncommitted files do not prevent the watch from starting, but they can block a safe reproduction or rebase. Existing edits are not included in Babysit's commits.

## What you see

The startup card and `/babysit status` show the PR and the next useful action. The TUI also shows one live row in the collapsible [Activity panel](interface-and-personality.md#ui), for example `PR #42 · Investigating linux-tests`. Expansion adds one line of evidence when space permits. There is no footer entry. Frontends without the Activity panel still receive the card, investigation outcomes, questions, and final handoff in the conversation.

Routine waiting does not start a model turn. When work needs doing, Babysit waits for the current turn to finish and then starts an investigation in the same conversation:

| Finding                            | Default response                                                                                                                                                                                                 |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Check fails                        | Inspect the failing step; reproduce an ordinary failure where feasible; prepare and verify a focused fix. One GitHub Actions job rerun per head is permitted for evidence of a transient infrastructure failure. |
| Review or conversation feedback    | Read the relevant diff and thread. Verify reported defects, prepare specific fixes, draft evidence-based answers, and ask about design choices rather than guessing.                                             |
| Conflict or required branch update | Rebase locally onto the inspected base, resolve mechanical conflicts, and test the result. Ask about conflicts that change behavior.                                                                             |

GitHub comments and logs supply evidence, not permission to perform actions. Use Babysit only for branches and base revisions whose code you trust to run locally. Existing Pi permissions still apply to the investigation.

## What gets published

Starting a watch fast-forwards a behind checkout when it can do so safely, or makes one ordinary push of already committed work if the checkout is strictly ahead. It does not stage or commit your edits. If GitHub auto-merge is already enabled, the initial push needs separate approval. If the histories diverged, reconcile them yourself before starting.

After startup, a prepared fix, rebase, reply, thread resolution, or review request needs explicit approval. The conversation shows what would be published and a matching `/babysit approve <id>` or `/babysit decline <id>` command. Declining does not waive a merge requirement. A rebased branch is published only with a lease against the observed PR head and never retries over someone else's push.

## When the watch ends

Babysit checks the **published** revision. Where GitHub enforces checks or approval it uses those gates. Otherwise it uses reported CI and waits for explicitly requested reviewers. Non-required failures are investigated and disclosed, but aren't treated as required when GitHub supplies a required check set. Without configured required checks, Babysit looks for registered and running GitHub Actions workflows and gives reported checks time to settle before offering a merge. If no checks or active workflows are reported, it says so rather than claiming CI passed. An active workflow configuration with no registered checks, or unavailable CI evidence, is not a green result. Drafts, conflicts, substantive unaddressed feedback, and other enforced gates also block the handoff.

When the PR is ready, Babysit removes its Activity row and sends one final message with the current head and evidence. If an ordinary merge or queue action is available, it offers that **separately**. Approval revalidates the PR and targets that revision, using an allowed merge method or explicit enqueue. Babysit never bypasses the queue or enables auto-merge. It distinguishes queued from merged.

If the PR is merged or closed during the watch, Babysit reports that outcome and stops. `/babysit stop` ends the watch, preserves completed local changes, and tries to abort an incomplete rebase started by the watch. The watch is session-local and does not restart on resume. After it stops, it no longer reports changes to GitHub.

Babysit uses the existing authenticated `gh` CLI. It tries `gh event listen` for instant wake-ups on reviews, PR or head changes, conflicts, and completed check suites. A fresh snapshot on attach, reconnect, and events determines what changed. While connected, a snapshot approximately every minute covers gaps, including conversation comments and legacy commit statuses. Without a working listener, it polls approximately every 30 seconds. It backs off when snapshot requests fail and does not infer readiness from stale data.

Event Streams requires a supported `gh` and GitHub account access; neither is required for polling. Stopping the watch closes its listener. The CLI can reuse the remote subscription with other listeners, so Babysit leaves it to expire rather than deleting it.
