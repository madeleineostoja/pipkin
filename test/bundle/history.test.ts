import {
  createCodemodeExtension,
  createEventBus,
  getAgentDir,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createGitWorktrees } from "#test/git-worktrees";
import {
  createManagedSessionHarness,
  managedSessionContext,
} from "#test/managed-session";
import context from "../../src/extensions/context/index.ts";
import history from "../../src/extensions/history/index.ts";
import processes from "../../src/extensions/processes/index.ts";
import sandbox from "../../src/extensions/sandbox/index.ts";
import { SubagentRuntime } from "../../src/extensions/subagents/runtime.ts";
import { bindSandboxHost } from "../../src/extensions/sandbox/runtime.ts";

const factories = () => [
  sandbox,
  context,
  history,
  processes,
  createCodemodeExtension({ mode: "on" }),
];

it("finds a disposed review from a sibling worktree and only opens its authentic captured evidence", async () => {
  const fixture = createGitWorktrees();
  const { first, second } = fixture;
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
  const parentBus = createEventBus();
  const parentSandbox = bindSandboxHost(parentBus, () => false);
  const runtimeParent = SessionManager.create(
    first,
    join(getAgentDir(), "sessions", "history-fixture"),
  );
  const { session: parent } = await sourceHarness.createSession({
    cwd: first,
    sessionManager: runtimeParent,
    tools: ["bash"],
  });
  let stop: (() => Promise<void>) | undefined;
  try {
    const bindOptions = { mode: "print" as const, shutdownHandler: () => {} };
    await parent.bindExtensions(bindOptions);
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

    const worker = await createManagedSessionHarness(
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
        if ("history_search" in tools || "history_read" in tools) throw new Error("worker History tool leaked");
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
    const runtime = new SubagentRuntime(
      {
        events: parentBus,
        getActiveTools: () => [
          "bash",
          "codemode",
          "history_search",
          "history_read",
          "process_start",
          "process_wait",
        ],
        appendUsage: () => {},
      } as never,
      { createSession: worker.createSession },
    );
    stop = async () => {
      await runtime.dispose();
    };
    const review = await runtime.runPublicAgent({
      type: "Review",
      prompt: "Check the review proof.",
      cwd: first,
      ctx: {
        ...managedSessionContext(worker),
        cwd: first,
        sessionManager: runtimeParent,
      } as never,
    });
    expect(review).toMatchObject({
      status: "completed",
      cleanupComplete: true,
      historyReference: expect.any(String),
    });
    expect(worker.sessions[0]?.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: "toolResult",
          toolCallId: "quoted-reference",
          isError: false,
        }),
      ]),
    );
    await runtime.dispose();
    stop = undefined;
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
        const search = await tools.history_search({query:"investigation complete"});
        const hit = search.results.find(item => item.kind === "Review");
        if (!hit || hit.parentSession !== ${JSON.stringify(runtimeParent.getSessionId())}) throw new Error("archived Review not found: " + JSON.stringify(search));
        const archive = await tools.history_read({reference:${JSON.stringify(review.historyReference)},selection:{type:"exchange",radius:3}});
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
          const fork = await tools.history_read({reference:source});
          const result = fork.exchange.at(-1);
          if (!result.outputReferences.includes(${JSON.stringify(foreign)})) throw new Error("fork fixture missing link");
          const read = await tools.history_read({reference:result.reference,selection:{type:"output",outputReference:${JSON.stringify(foreign)}}});
          if (read.ok !== available) throw new Error("unexpected fork capture availability: " + JSON.stringify(read));
        }
        text("read archived evidence without a worker");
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
      cwd: second,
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
                  "read archived evidence without a worker",
                ),
              },
            ]),
          }),
        ]),
      );
      expect(worker.sessions).toHaveLength(1);
    } finally {
      await session.extensionRunner.emit({
        type: "session_shutdown",
        reason: "quit",
      });
      session.dispose();
    }
  } finally {
    await stop?.();
    parent.dispose();
    parentSandbox.dispose();
    fixture.cleanup();
  }
});
