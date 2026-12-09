import { SessionManager } from "@earendil-works/pi-coding-agent";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createGitWorktrees } from "#test/git-worktrees";
import { gitProjectKey } from "#lib/git";
import { createHistory } from "./history.ts";
import { projectEntryType } from "./transcript.ts";

async function mark(session: SessionManager) {
  session.appendCustomEntry(projectEntryType, {
    sessionId: session.getSessionId(),
    cwd: session.getCwd(),
    project: await gitProjectKey(session.getCwd()),
  });
}

function say(session: SessionManager, content: string) {
  return session.appendMessage({
    role: "user",
    content,
    timestamp: Date.now(),
  });
}

it("finds prior work across linked checkouts without merging siblings or exposing edited history", async () => {
  const fixture = createGitWorktrees();
  const { root, first, second, agentDir, git } = fixture;
  try {
    const clone = join(root, "clone");
    git(root, "clone", "-q", first, clone);
    const session = SessionManager.create(
      first,
      join(agentDir, "sessions", "first"),
    );
    const foreign = SessionManager.create(
      clone,
      join(agentDir, "sessions", "clone"),
    );
    await mark(foreign);
    say(foreign, "unrelatedclone crossworktree");
    const pivot = say(session, "crossworktree originalproposal");
    const omitted = say(session, "privateplaceholder");
    const left = say(session, "leftforkdecision");
    session.appendCompaction("Compacted source", left, 1200);
    session.appendContextEdit(pivot, {
      content: "crossworktree revisedproposal",
    });
    session.appendContextEdit(omitted, null);
    session.branch(pivot);
    say(session, "rightforkdecision");

    const history = await createHistory({ agentDir, cwd: second });
    expect((await history.search("privateplaceholder")).results).toEqual([]);
    expect((await history.search("unrelatedclone")).results).toEqual([]);
    const leftHit = (await history.search("revisedproposal")).results[0]!;
    expect(leftHit).toMatchObject({
      checkout: first,
      selectedBranch: "unknown",
    });
    const leftExchange = await history.inspect(leftHit.reference, 3);
    expect(leftExchange?.exchange.map((entry) => entry.text)).toEqual([
      "crossworktree revisedproposal",
      "leftforkdecision",
    ]);
    const rights = (await history.search("originalproposal")).results;
    expect(rights).toHaveLength(1);
    expect(rights[0]?.branch).not.toEqual(leftHit.branch);
    expect(
      (await history.inspect(rights[0]!.reference))?.exchange.map(
        (entry) => entry.text,
      ),
    ).toEqual(["crossworktree originalproposal", "rightforkdecision"]);

    session.appendContextEdit(pivot, null);
    expect((await history.search("originalproposal")).results).toEqual([]);
    expect(await history.inspect(rights[0]!.reference)).toBeUndefined();

    writeFileSync(join(history.directory, "index.sqlite"), "not a database");
    await history.reset();
    expect((await history.search("revisedproposal")).results).toHaveLength(1);
    rmSync(session.getSessionFile()!);
    expect(await history.inspect(leftHit.reference)).toBeUndefined();
    expect((await history.search("revisedproposal")).results).toEqual([]);
  } finally {
    fixture.cleanup();
  }
});

it("finds recorded work from a removed worktree without exposing a broken transcript", async () => {
  const fixture = createGitWorktrees();
  const { first, second, agentDir, git } = fixture;
  try {
    const directory = join(agentDir, "sessions", "remembered");
    const known = SessionManager.create(second, directory);
    await mark(known);
    say(known, "rememberedcheckout");
    const malformed = SessionManager.create(
      first,
      join(agentDir, "sessions", "malformed"),
    );
    await mark(malformed);
    say(malformed, "malformedomission");
    const file = malformed.getSessionFile()!;
    // If a parser skipped a torn edit, it could return the raw text instead.
    writeFileSync(file, '{"type":"context_edit"\n', { flag: "a" });
    git(first, "worktree", "remove", second);
    const history = await createHistory({ cwd: first, agentDir });
    expect((await history.search("rememberedcheckout")).results).toHaveLength(
      1,
    );
    expect((await history.search("malformedomission")).results).toEqual([]);
  } finally {
    fixture.cleanup();
  }
});
