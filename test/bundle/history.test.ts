import {
  createCodemodeExtension,
  getAgentDir,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createGitWorktrees } from "#test/git-worktrees";
import {
  createManagedSessionHarness,
  useLocalFixtureExecution,
} from "#test/managed-session";
import context from "../../src/extensions/context/index.ts";
import history from "../../src/extensions/history/index.ts";
import processes from "../../src/extensions/processes/index.ts";
import sandbox from "../../src/extensions/sandbox/index.ts";

const factories = () => [
  sandbox,
  context,
  history,
  processes,
  createCodemodeExtension({ mode: "on" }),
];

it("finds a saved session globally outside Git and only opens its authentic captured evidence", async () => {
  const fixture = createGitWorktrees();
  const { first, root } = fixture;
  const sourceHarness = await createManagedSessionHarness(
    [
      fauxAssistantMessage(
        fauxToolCall(
          "bash",
          { command: "printf foreign-evidence" },
          { id: "parent-bash" },
        ),
      ),
      fauxAssistantMessage("parent verified"),
    ],
    { extensionFactories: factories() },
  );
  const runtimeParent = SessionManager.create(
    first,
    join(getAgentDir(), "sessions", "history-fixture"),
  );
  const { session: parent } = await sourceHarness.createSession({
    cwd: first,
    sessionManager: runtimeParent,
    tools: ["bash"],
  });
  try {
    const bindOptions = { mode: "print" as const, shutdownHandler: () => {} };
    await parent.bindExtensions(bindOptions);
    await useLocalFixtureExecution(parent);
    await parent.prompt("Check unrelated evidence first.");
    const body = parent.messages
      .flatMap((message) =>
        message.role === "toolResult"
          ? message.content.flatMap((block) =>
              block.type === "text" ? [block.text] : [],
            )
          : [],
      )
      .join("\n");
    const foreign = body.match(/out:v1:[a-f0-9]+:[a-f0-9-]+/)?.[0];
    expect(foreign).toBeDefined();

    const source = await createManagedSessionHarness(
      [
        fauxAssistantMessage(
          fauxToolCall(
            "bash",
            { command: "printf review-proof-test", presentation: "status" },
            { id: "review-bash" },
          ),
        ),
        fauxAssistantMessage(
          fauxToolCall(
            "codemode",
            {
              code: `
        const started = await tools.process_start({command:"printf nested-process-proof",description:"history test"});
        const done = await tools.process_wait({id:started.process.id});
        if (!done.ok) throw new Error("process failed: " + JSON.stringify(done));
        text("process-capture-marker " + done.outputRef);
        text("quoted-foreign-marker ${foreign}");
      `,
            },
            { id: "quoted-reference" },
          ),
        ),
        fauxAssistantMessage("review investigation complete"),
      ],
      { extensionFactories: factories() },
    );
    const { session: investigation } = await source.createSession({
      cwd: first,
      sessionManager: SessionManager.create(
        first,
        join(getAgentDir(), "sessions", "history-fixture"),
      ),
      tools: ["bash", "codemode", "process_start", "process_wait"],
    });
    try {
      await investigation.bindExtensions(bindOptions);
      await useLocalFixtureExecution(investigation);
      await investigation.prompt("Check the review proof.");
      expect(investigation.messages).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            role: "toolResult",
            toolCallId: "quoted-reference",
            isError: false,
          }),
        ]),
      );
    } finally {
      await investigation.extensionRunner.emit({
        type: "session_shutdown",
        reason: "quit",
      });
      investigation.dispose();
    }
    await parent.extensionRunner.emit({
      type: "session_shutdown",
      reason: "quit",
    });
    parent.dispose();

    const originalFile = runtimeParent.getSessionFile()!;
    const parentResult = runtimeParent
      .getEntries()
      .find(
        (entry) =>
          entry.type === "message" && entry.message.role === "toolResult",
      )!;
    const after = SessionManager.open(originalFile);
    after.createBranchedSession(parentResult.id);
    const before = SessionManager.open(originalFile);
    before.createBranchedSession(parentResult.parentId!);
    before.appendMessage({
      role: "toolResult",
      toolName: "codemode",
      toolCallId: "quote-before",
      content: [{ type: "text", text: `quoted before the result ${foreign}` }],
      details: { calls: [] },
      isError: false,
      timestamp: Date.now(),
    });
    const omitted = SessionManager.open(originalFile);
    omitted.createBranchedSession(parentResult.id);
    omitted.appendContextEdit(parentResult.id, null);
    omitted.appendMessage({
      role: "toolResult",
      toolName: "codemode",
      toolCallId: "quote-after",
      content: [
        { type: "text", text: `quoted after the omitted result ${foreign}` },
      ],
      details: { calls: [] },
      isError: false,
      timestamp: Date.now(),
    });

    const fresh = await createManagedSessionHarness(
      [
        fauxAssistantMessage(
          fauxToolCall(
            "codemode",
            {
              code: `
        const local = await tools.history_search({query:"investigation complete"});
        if (local.ok || !local.error.message.includes("requires a local Git worktree")) throw new Error("project search did not stay scoped: " + JSON.stringify(local));
        const semantic = await tools.history_search({scope:"global",query:"nonexistenttoken",purpose:"review proof investigation"});
        if (semantic.mode !== "hybrid" || !semantic.results.some(item => item.dialogue.some(line => line.text === "review investigation complete"))) throw new Error("missing semantic evidence: " + JSON.stringify(semantic));
        const search = await tools.history_search({scope:"global",query:"investigation complete"});
        if (search.scope !== "global") throw new Error("search scope missing: " + JSON.stringify(search));
        const hit = search.results.find(item => item.role === "assistant");
        if (!hit) throw new Error("saved investigation not found: " + JSON.stringify(search));
        const archive = await tools.history_read({reference:hit.reference});
        const entry = archive.exchange.find(item => item.outputReferences.some(ref => ref !== ${JSON.stringify(foreign)}));
        if (!entry) throw new Error("capture link missing: " + JSON.stringify(archive));
        const output = await tools.history_read({reference:entry.reference,selection:{type:"output",outputReference:entry.outputReferences[0]}});
        if (!output.ok || !output.source.outputComplete || !output.content[0].text.includes("review-proof-test")) throw new Error("authentic capture missing: " + JSON.stringify(output));
        const quoted = archive.exchange.find(item => item.text.includes("quoted-foreign-marker") && item.outputReferences.length);
        if (!quoted) throw new Error("fixture did not retain quoted reference");
        const foreign = await tools.history_read({reference:quoted.reference,selection:{type:"output",outputReference:${JSON.stringify(foreign)}}});
        if (foreign.ok || foreign.error.code !== "not_found") throw new Error("quoted reference leaked foreign evidence");
        const processRef = quoted.outputReferences.find(ref => ref !== ${JSON.stringify(foreign)});
        const processOutput = await tools.history_read({reference:quoted.reference,selection:{type:"output",outputReference:processRef}});
        if (!processOutput.ok || !processOutput.content[0].text.includes("nested-process-proof")) throw new Error("nested process capture not linked: " + JSON.stringify(processOutput));
        for (const [source, available] of ${JSON.stringify([
          [after.getSessionId(), true],
          [before.getSessionId(), false],
          [omitted.getSessionId(), false],
        ])}) {
          const links = await tools.history_search({scope:"global",query: available ? "foreign evidence" : "quoted result", limit:12});
          const result = links.results.find(item => item.source === source && item.role === "toolResult");
          if (!result) throw new Error("missing fork evidence: " + JSON.stringify(links));
          const fork = await tools.history_read({reference:result.reference,selection:{type:"exchange",radius:0}});
          if (!fork.exchange[0]?.outputReferences.includes(${JSON.stringify(foreign)})) throw new Error("fork fixture missing link");
          const read = await tools.history_read({reference:result.reference,selection:{type:"output",outputReference:${JSON.stringify(foreign)}}});
          if (read.ok !== available) throw new Error("unexpected fork capture availability: " + JSON.stringify(read));
        }
        text("read global historical evidence from outside Git");
      `,
            },
            { id: "historical-evidence" },
          ),
        ),
        fauxAssistantMessage("done"),
      ],
      { extensionFactories: factories() },
    );
    const { session } = await fresh.createSession({
      cwd: root,
      tools: ["codemode", "history_search", "history_read"],
    });
    try {
      await session.bindExtensions(bindOptions);
      await session.prompt("Use the prior review if relevant.");
      expect(session.messages).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            role: "toolResult",
            toolCallId: "historical-evidence",
            isError: false,
            content: expect.arrayContaining([
              {
                type: "text",
                text: expect.stringContaining(
                  "read global historical evidence from outside Git",
                ),
              },
            ]),
          }),
        ]),
      );
    } finally {
      await session.extensionRunner.emit({
        type: "session_shutdown",
        reason: "quit",
      });
      session.dispose();
    }
  } finally {
    parent.dispose();
    fixture.cleanup();
  }
});
