import { compact, type Snapshot } from "./state";
import type { WorkItem } from "./work";

export function literal(value: string, limit?: number): string {
  const text = compact(value, limit);
  if (!/^[#+=-]|[\\`*_[\]<>~$|]|&[\w#]+;/.test(text)) {
    return text;
  }
  // Pi can display backslash escapes verbatim. Code spans protect Markdown
  // punctuation in dynamic text without adding visible escapes.
  const ticks = Math.max(
    0,
    ...(text.match(/`+/g) ?? []).map((run) => run.length),
  );
  const fence = "`".repeat(ticks + 1);
  return `${fence} ${text} ${fence}`;
}

export function link(pr: Snapshot) {
  const { owner, repo, number, url } = pr.target;
  return `[${owner}/${repo}#${number}](${url})`;
}

export function statusMarkdown(
  pr: Snapshot,
  next: string,
  items: WorkItem[],
  progress: string[],
  localHead: string,
  error?: string,
) {
  const count = (state: string) =>
    pr.checks.filter((check) => check.state === state).length;
  const review =
    pr.review === "APPROVED"
      ? "Approved"
      : pr.review === "CHANGES_REQUESTED"
        ? "Changes requested"
        : pr.approvalRequired
          ? "Approval required"
          : "No required approval";
  const open = pr.discussions.filter(
    (d) => d.kind === "thread" && !d.resolved,
  ).length;
  const merge =
    pr.queue === "queued"
      ? "In merge queue"
      : pr.conflict === "CONFLICTING"
        ? "Conflicts"
        : pr.conflict === "MERGEABLE"
          ? "No conflicts"
          : "Mergeability unknown";
  const attention = (item: WorkItem) =>
    item.disposition === "awaiting-user" || item.disposition === "blocked";
  const outstanding = items
    .filter((item) => item.disposition !== "assessed")
    .sort((a, b) => Number(attention(b)) - Number(attention(a)));
  const lines = [
    `### Babysit · ${link(pr)}`,
    "",
    `**${literal(pr.title, 200)}**`,
    "",
    `${literal(pr.headBranch)} → ${literal(pr.baseBranch)} · Published \`${pr.head.slice(0, 7)}\`${localHead !== pr.head ? ` · Local \`${localHead.slice(0, 7)}\`` : ""}`,
    "",
    `- **Checks:** ${pr.checks.length ? `${count("pass")} passed · ${count("fail")} failed · ${count("pending")} pending` : "None reported"}`,
    `- **Review:** ${review} · ${open} open ${open === 1 ? "thread" : "threads"}${pr.reviewers.length ? ` · Requested: ${literal(pr.reviewers.join(", "))}` : ""}`,
    `- **Merge:** ${merge}${pr.draft ? " · Draft" : ""}${pr.queue === "required" ? " · Merge queue required" : ""}${pr.autoMerge ? " · Auto-merge enabled" : ""}`,
  ];
  if (error) {
    lines.push("", `**Last known state** — ${literal(error, 240)}`);
  }
  if (progress.length) {
    lines.push(
      "",
      "**Recent progress**",
      ...progress.map((value) => `- ${literal(value, 220)}`),
    );
  }
  if (outstanding.length) {
    const labels = {
      "awaiting-user": "Needs your input",
      "awaiting-external": "Waiting",
      blocked: "Blocked",
      assessed: "Assessed",
    };
    lines.push(
      "",
      "**Outstanding**",
      ...outstanding
        .slice(0, 5)
        .map(
          (item) =>
            `- ${item.disposition ? `${labels[item.disposition]}: ` : ""}${literal(item.summary ?? item.title, 240)}`,
        ),
    );
    if (outstanding.length > 5) {
      lines.push(`- ${outstanding.length - 5} more`);
    }
  }
  lines.push("", `**Next:** ${literal(next, 200)}`);
  return lines.join("\n");
}
