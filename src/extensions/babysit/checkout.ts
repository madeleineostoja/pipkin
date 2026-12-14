import type { Call } from "./github";
import type { Snapshot } from "./state";

export type Location = { branch: string; head: string };

export async function locate(
  call: Call,
  signal: AbortSignal,
): Promise<Location> {
  const [branch, head] = await Promise.all([
    call("git", ["branch", "--show-current"], signal),
    call("git", ["rev-parse", "HEAD"], signal),
  ]);
  return { branch: branch.trim(), head: head.trim() };
}

function repository(url: string) {
  return /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([a-z\d][a-z\d-]*\/[a-z\d_.-]+?)(?:\.git)?\/?$/i
    .exec(url)?.[1]
    .toLowerCase();
}

export async function verifyCheckout(
  call: Call,
  location: Location,
  pr: Snapshot,
  signal: AbortSignal,
) {
  if (!location.branch || location.branch !== pr.headBranch || !pr.headRepo) {
    throw new Error(
      `Check out the PR head ${pr.headRepo}:${pr.headBranch} first.`,
    );
  }
  const remotes = (await call("git", ["remote"], signal))
    .trim()
    .split("\n")
    .filter(Boolean);
  for (const remote of remotes) {
    const urls = (
      await call(
        "git",
        ["remote", "get-url", "--push", "--all", "--", remote],
        signal,
      )
    )
      .trim()
      .split("\n");
    if (
      urls.length === 1 &&
      repository(urls[0]) === pr.headRepo.toLowerCase()
    ) {
      return;
    }
  }
  throw new Error(
    `No unambiguous GitHub push URL matches ${pr.headRepo}:${pr.headBranch}.`,
  );
}
