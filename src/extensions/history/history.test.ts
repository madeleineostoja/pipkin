import {
  fauxAssistantMessage,
  fauxText,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
import { createGitWorktrees } from "#test/git-worktrees";
import { gitProjectKey } from "#lib/git";
import { createHistory } from "./history.ts";
import { projectEntryType } from "./transcript.ts";

it("groups long investigations, keeps mixed evidence and suppresses only identifiable History calls", async () => {
  const fixture = createGitWorktrees();
  const { first, agentDir } = fixture;
  try {
    const session = SessionManager.create(
      first,
      join(agentDir, "sessions", "long"),
    );
    const history = await createHistory({ agentDir, cwd: first });
    const result = (
      id: string,
      text: string,
      names: string[],
      usesModel = false,
    ) =>
      session.appendMessage({
        role: "toolResult",
        toolCallId: id,
        usage: usesModel ? fauxAssistantMessage("model").usage : undefined,
        toolName: "codemode",
        content: [fauxText(text)],
        timestamp: Date.now(),
        isError: false,
        details: { calls: names.map((name) => ({ name })) },
      });
    result("early", "unanchored_symbol", []);
    say(session, "investigate watcher");
    session.appendMessage(
      fauxAssistantMessage([
        fauxText("History might help"),
        fauxToolCall("codemode", { code: "selfscript" }, { id: "self" }),
      ]),
    );
    result("self", "selfresult", ["history_read", "history_search"]);
    session.appendMessage(
      fauxAssistantMessage([
        fauxText("checking again"),
        fauxToolCall("codemode", { code: "mixedscript" }, { id: "mixed" }),
      ]),
    );
    result("model", "classification", ["history_search"], true);
    result("mixed", "mixedresult", ["history_search", "bash"]);
    for (let n = 0; n < 40; n++) {
      result(String(n), "E_BUSY repeated", ["bash"]);
    }
    const pivot = session.appendMessage(
      fauxAssistantMessage("conclusion: narrower permission"),
    );
    say(session, "repeated reminder");
    session.branch(pivot);
    say(session, "other branch");
    expect((await history.search("unanchored_symbol")).results).toHaveLength(1);
    for (const query of ["selfscript", "selfresult"]) {
      expect((await history.search(query)).results).toEqual([]);
    }
    for (const query of [
      "History",
      "mixedscript",
      "mixedresult",
      "classification",
    ]) {
      expect((await history.search(query)).results).toHaveLength(1);
    }
    expect(
      (await history.search("repeated", { limit: 2 })).results.map(
        (hit) => hit.kind,
      ),
    ).toEqual(["dialogue", "result"]);
    const hit = (await history.search("E_BUSY")).results[0]!;
    expect(hit.dialogue.map((item) => item.text)).toEqual([
      "investigate watcher",
      "conclusion: narrower permission",
    ]);
    const opened = await history.inspect(hit.reference);
    expect(opened?.exchange.map((item) => item.text)).toEqual(
      expect.arrayContaining([
        "investigate watcher",
        "E_BUSY repeated",
        "conclusion: narrower permission",
      ]),
    );
    expect(opened?.omitted).toBeGreaterThan(30);
    expect((await history.inspect(hit.reference, 0))?.exchange).toHaveLength(1);
    expect((await history.search("watcher conclusion")).results).toMatchObject([
      { role: "user", excerpt: "investigate watcher" },
    ]);
    session.appendMessage({
      role: "user",
      content: [{ type: "image", mimeType: "image/png", data: "imageonly" }],
      timestamp: Date.now(),
    });
    session.appendMessage(fauxAssistantMessage("screen capture"));
    expect((await history.search("branch screen")).results).toEqual([]);
    expect((await history.search("screen")).results[0]?.dialogue).toHaveLength(
      1,
    );
  } finally {
    fixture.cleanup();
  }
});

vi.mock("@yarflam/potion-base-8m", { spy: true });

it("embeds only changed dialogue, invalidates edited and incompatible inputs, and falls back without swallowing cancellation", async () => {
  const fixture = createGitWorktrees();
  const { first, agentDir } = fixture;
  const potion = await import("@yarflam/potion-base-8m");
  const embed = vi.mocked(potion.embed);
  try {
    const history = await createHistory({ agentDir, cwd: first });
    const session = SessionManager.create(
      first,
      join(agentDir, "sessions", "vectors"),
    );
    const outside = SessionManager.create(
      fixture.root,
      join(agentDir, "sessions", "outside"),
    );
    say(outside, "watcher settings in a different project");
    const original = say(session, "permission for file watchers");
    session.appendMessage(
      fauxAssistantMessage(fauxToolCall("bash", { command: "secretcommand" })),
    );
    const search = (signal?: AbortSignal) =>
      history.search("missingterm", { signal, purpose: "file access" });
    const file = join(history.directory, "index.sqlite");
    expect((await history.search("missingterm")).results).toEqual([]);
    expect(embed).not.toHaveBeenCalled();
    const hit = (await search()).results[0]!;
    expect(hit.kind).toBe("semantic");
    expect(embed.mock.calls.flat(2)).not.toContainEqual(
      expect.stringContaining("secretcommand"),
    );
    expect(embed.mock.calls.flat(2)).not.toContain(
      "watcher settings in a different project",
    );
    embed.mockClear();
    expect(
      (
        await history.search("missingterm", {
          scope: "global",
          purpose: "watcher settings in a different project",
        })
      ).results,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source: outside.getSessionId(),
          kind: "semantic",
        }),
      ]),
    );
    expect(embed.mock.calls.slice(1).flat(2)).toContain(
      "watcher settings in a different project",
    );
    expect(embed.mock.calls.flat(2)).not.toContain(
      "permission for file watchers",
    );
    embed.mockClear();
    expect((await search()).mode).toBe("hybrid");
    say(session, "second message");
    await search();
    expect(embed.mock.calls.flat(2)).not.toContain(
      "permission for file watchers",
    );
    expect(embed.mock.calls.flat(2)).toContain("second message");
    session.appendContextEdit(original, null);
    expect(await history.inspect(hit.reference)).toBeUndefined();
    expect(JSON.stringify(await search())).not.toContain(
      "permission for file watchers",
    );
    const db = new DatabaseSync(file);
    try {
      expect(db.prepare("SELECT count(*) AS n FROM vectors").get()?.n).toBe(2);
      db.exec("UPDATE vectors SET model='incompatible'");
    } finally {
      db.close();
    }
    embed.mockClear();
    await search();
    expect(embed.mock.calls.flat(2)).toContain("second message");
    // Simulate a concurrent writer while inference has released the index lease.
    const originalEmbed = embed.getMockImplementation()!;
    embed.mockImplementationOnce(async (texts) => {
      say(session, "added while searching");
      return originalEmbed(texts);
    });
    expect((await search()).mode).toBe("lexical_fallback");
    embed.mockRejectedValueOnce(new Error("unavailable"));
    expect(
      await history.search("second", { limit: 1, purpose: "message" }),
    ).toMatchObject({
      mode: "lexical_fallback",
      results: [{ excerpt: "second message" }],
    });
    const controller = new AbortController();
    embed.mockImplementationOnce(async () => {
      controller.abort();
      throw new Error("stopped");
    });
    await expect(search(controller.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
  } finally {
    embed.mockRestore();
    fixture.cleanup();
  }
});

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

    rmSync(history.directory, { recursive: true });
    expect((await history.search("revisedproposal")).results).toHaveLength(1);
    rmSync(session.getSessionFile()!);
    expect(await history.inspect(leftHit.reference)).toBeUndefined();
    expect((await history.search("revisedproposal")).results).toEqual([]);
  } finally {
    fixture.cleanup();
  }
});

it("applies project scope before limiting matches and opens global evidence outside Git", async () => {
  const fixture = createGitWorktrees();
  const { root, first, second, agentDir, git } = fixture;
  try {
    const clone = join(root, "clone");
    git(root, "clone", "-q", first, clone);
    const other = SessionManager.create(
      clone,
      join(agentDir, "sessions", "clone"),
    );
    const local = SessionManager.create(
      first,
      join(agentDir, "sessions", "local"),
    );
    const nonGit = SessionManager.create(
      root,
      join(agentDir, "sessions", "outside"),
    );
    // Single-entry matches outrank exchange-wide ones; flood the unfiltered window.
    for (let n = 0; n < 8; n++) {
      say(other, "scopeprobe sharedword " + n);
    }
    say(local, "scopeprobe");
    local.appendMessage(fauxAssistantMessage("sharedword"));
    say(nonGit, "standalone scopeprobe");

    const project = await createHistory({ cwd: second, agentDir });
    const localSearch = await project.search("scopeprobe sharedword", {
      limit: 1,
    });
    expect(localSearch).toMatchObject({
      scope: "project",
      results: [{ source: local.getSessionId(), kind: "discussion" }],
      truncated: false,
    });

    const outside = await createHistory({ cwd: root, agentDir });
    await expect(outside.search("scopeprobe")).rejects.toThrow(
      "requires a local Git worktree",
    );
    const globalSearch = await outside.search("scopeprobe", {
      scope: "global",
      limit: 12,
    });
    expect(globalSearch.scope).toBe("global");
    expect(new Set(globalSearch.results.map((hit) => hit.source))).toEqual(
      new Set([
        local.getSessionId(),
        other.getSessionId(),
        nonGit.getSessionId(),
      ]),
    );
    const hit = globalSearch.results.find(
      (result) => result.source === other.getSessionId(),
    )!;
    const opened = await outside.inspect(hit.reference);
    expect(opened?.provenance).toMatchObject({ checkout: clone });
    const anchor = opened?.exchange.find(
      (entry) => entry.reference === hit.reference,
    );
    expect(anchor?.text).toContain("scopeprobe sharedword");
    expect(await project.inspect(hit.reference)).toEqual(opened);
  } finally {
    fixture.cleanup();
  }
});

it("keeps missing legacy worktrees searchable only globally, without exposing a broken transcript", async () => {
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
    const legacy = SessionManager.create(second, directory);
    for (let n = 0; n < 8; n++) {
      say(legacy, "legacycheckout " + n);
    }
    const history = await createHistory({ cwd: first, agentDir });
    expect(
      (await history.search("legacycheckout")).results.length,
    ).toBeGreaterThan(0);
    git(first, "worktree", "remove", second);
    expect(
      (
        await history.search("legacycheckout", {
          limit: 1,
          purpose: "legacycheckout rememberedcheckout",
        })
      ).results,
    ).toMatchObject([{ source: known.getSessionId() }]);
    expect((await history.search("rememberedcheckout")).results).toHaveLength(
      1,
    );
    expect((await history.search("legacycheckout")).results).toEqual([]);
    const saved = (await history.search("legacycheckout", { scope: "global" }))
      .results[0]!;
    expect(saved.source).toBe(legacy.getSessionId());
    expect(await history.inspect(saved.reference)).toBeDefined();
    expect(
      (await history.search("malformedomission", { scope: "global" })).results,
    ).toEqual([]);
  } finally {
    fixture.cleanup();
  }
});
