import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createEventBus,
  createCodemodeExtension,
  type ExtensionAPI,
} from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import {
  createManagedSessionHarness,
  managedSessionContext,
  MANAGED_TEST_MODEL,
  MANAGED_TEST_PROVIDER,
} from "#test/managed-session";
import { startSandboxManagedExecution } from "#sandbox/bash";
import { bindSandboxManagedExecutor } from "../../src/extensions/sandbox/bash-binding.ts";
import context from "../../src/extensions/context/index.ts";
import processes from "../../src/extensions/processes/index.ts";
import sandbox from "../../src/extensions/sandbox/index.ts";
import {
  bindSandboxHost,
  prepareSandboxChild,
} from "../../src/extensions/sandbox/runtime.ts";
import { SubagentRuntime } from "../../src/extensions/subagents/runtime.ts";
import { afterEach, describe, expect, it } from "vitest";

const directories: string[] = [];

function captureChildSandboxMode(value: {
  mode?: { enabled: boolean; writeMode: string };
}) {
  return (pi: ExtensionAPI): void => {
    pi.on("session_start", () => {
      const probeBus = createEventBus();
      const pending = prepareSandboxChild(pi.events, probeBus);
      if (!pending) {
        return;
      }
      const probe = bindSandboxHost(probeBus, () => true);
      value.mode = probe.inherited;
      probe.dispose();
      pending.dispose();
    });
  };
}

afterEach(async () => {
  while (directories.length) {
    rmSync(directories.pop()!, { force: true, recursive: true });
  }
});

describe("Sandbox child binding", () => {
  it("uses the managed child host for outcomes and revokes it after the parent handoff", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "pipkin-sandbox-child-"));
    directories.push(workspace);
    const canonicalWorkspace = realpathSync(workspace);
    const parentBus = createEventBus();
    const parentMode = bindSandboxHost(parentBus, () => false);
    const parentExecutor = bindSandboxManagedExecutor(parentBus, async () => ({
      pid: 999,
      completion: Promise.resolve({
        exitCode: 0,
        signal: null,
        termination: "natural",
        outputComplete: true,
      }),
      stop: async () => ({
        exitCode: 0,
        signal: null,
        termination: "stopped",
        outputComplete: true,
      }),
    }));
    const childSandbox = {} as {
      mode?: { enabled: boolean; writeMode: string };
    };
    const harness = await createManagedSessionHarness(
      [
        fauxAssistantMessage(
          fauxToolCall(
            "bash",
            {
              command:
                'printf \'child retained:%s:%s\' "$PWD" "$PI_SESSION_ID"',
            },
            { id: "child-outcome" },
          ),
        ),
        fauxAssistantMessage(
          fauxToolCall(
            "codemode",
            { code: "text(await tools.output_list({}));" },
            { id: "child-recall" },
          ),
        ),
        fauxAssistantMessage(
          fauxToolCall(
            "process_start",
            {
              command: 'printf "managed:%s:%s" "$PWD" "$PI_SESSION_ID"',
              description: "verify child process binding",
            },
            { id: "child-process-start" },
          ),
        ),
        fauxAssistantMessage(
          fauxToolCall(
            "codemode",
            { code: 'text(await tools.process_wait({id:"process-1"}));' },
            { id: "child-process-result" },
          ),
        ),
        fauxAssistantMessage("child handoff"),
      ],
      {
        extensionFactories: [
          sandbox,
          context,
          processes,
          captureChildSandboxMode(childSandbox),
          createCodemodeExtension({ mode: "on" }),
        ],
      },
    );
    const runtime = new SubagentRuntime(
      {
        events: parentBus,
        getActiveTools: () => [
          "bash",
          "output_list",
          "codemode",
          "read_output",
          "process_start",
          "process_wait",
          "process_inspect",
          "process_stop",
        ],
      } as never,
      {
        createSession: harness.createSession,
        modelPresets: {
          low: {
            model: `${MANAGED_TEST_PROVIDER}/${MANAGED_TEST_MODEL}`,
            thinking: "low",
          },
        },
      },
    );
    try {
      await expect(
        startSandboxManagedExecution(parentBus, {
          toolCallId: "parent-marker",
          command: "printf parent",
          cwd: workspace,
          signal: undefined,
          onOutput: () => {},
          ctx: {} as never,
        }),
      ).resolves.toMatchObject({ pid: 999 });

      const child = await runtime.runPublicAgent({
        type: "Review",
        prompt: "inspect the child binding",
        description: "child binding",
        cwd: workspace,
        ctx: { ...managedSessionContext(harness), cwd: workspace } as never,
      });
      const session = harness.sessions[0]!;
      const childBus = harness.eventBuses[0]!;

      expect(child).toMatchObject({
        status: "completed",
        cwd: workspace,
        owner: "public-tool",
        result: "child handoff",
      });
      expect(session.messages).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            role: "toolResult",
            toolCallId: "child-outcome",
            toolName: "bash",
            isError: false,
          }),
          expect.objectContaining({
            role: "toolResult",
            toolCallId: "child-recall",
            toolName: "codemode",
            content: expect.arrayContaining([
              expect.objectContaining({
                type: "text",
                text: expect.stringContaining('"sourceTool":"bash"'),
              }),
            ]),
            isError: false,
          }),
          expect.objectContaining({
            role: "toolResult",
            toolCallId: "child-process-result",
            toolName: "codemode",
            content: expect.arrayContaining([
              expect.objectContaining({
                type: "text",
                text: expect.stringContaining(
                  `managed:${canonicalWorkspace}:${session.sessionId}`,
                ),
              }),
            ]),
            isError: false,
          }),
        ]),
      );
      expect(childBus).not.toBe(parentBus);
      expect(childSandbox.mode).toEqual({
        enabled: false,
        writeMode: "repository-read-only",
      });
      await expect(
        startSandboxManagedExecution(childBus, {
          toolCallId: "child-after-shutdown",
          command: "printf child",
          cwd: workspace,
          signal: undefined,
          onOutput: () => {},
          ctx: {} as never,
        }),
      ).rejects.toThrow("unavailable");
    } finally {
      await runtime.dispose();
      parentExecutor.dispose();
      parentMode.dispose();
    }
  });

  it("assembles enabled repository-read-only children without direct mutation tools", async () => {
    const workspace = mkdtempSync(
      join(tmpdir(), "pipkin-sandbox-readonly-child-"),
    );
    directories.push(workspace);
    const parentBus = createEventBus();
    const parentMode = bindSandboxHost(parentBus, () => true);
    const childSandbox = {} as {
      mode?: { enabled: boolean; writeMode: string };
    };
    const harness = await createManagedSessionHarness(
      [fauxAssistantMessage("inspection complete")],
      {
        extensionFactories: [sandbox, captureChildSandboxMode(childSandbox)],
      },
    );
    const runtime = new SubagentRuntime(
      { events: parentBus, getActiveTools: () => ["read", "bash"] } as never,
      {
        createSession: harness.createSession,
        modelPresets: {
          high: {
            model: `${MANAGED_TEST_PROVIDER}/${MANAGED_TEST_MODEL}`,
            thinking: "high",
          },
        },
      },
    );

    try {
      await expect(
        runtime.runPublicAgent({
          type: "Review",
          prompt: "inspect the checkout",
          cwd: workspace,
          ctx: { ...managedSessionContext(harness), cwd: workspace } as never,
        }),
      ).resolves.toMatchObject({ status: "completed" });
      expect(childSandbox.mode).toEqual({
        enabled: true,
        writeMode: "repository-read-only",
      });
      const toolNames = harness.sessions[0]!.getAllTools().map(
        (tool) => tool.name,
      );
      expect(toolNames).not.toContain("write");
      expect(toolNames).not.toContain("edit");
    } finally {
      await runtime.dispose();
      parentMode.dispose();
    }
  });

  it("loads isolated process runtimes across public and nested workers", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "pipkin-process-adoption-"));
    directories.push(workspace);
    const canonicalWorkspace = realpathSync(workspace);
    const parentBus = createEventBus();
    const parentMode = bindSandboxHost(parentBus, () => false);
    const childModes: Array<{ enabled: boolean; writeMode: string }> = [];
    const captureMode = (pi: ExtensionAPI): void => {
      pi.on("session_start", () => {
        const probeBus = createEventBus();
        const pending = prepareSandboxChild(pi.events, probeBus);
        if (!pending) {
          return;
        }
        const probe = bindSandboxHost(probeBus, () => true);
        if (probe.inherited !== undefined) {
          childModes.push(probe.inherited);
        }
        probe.dispose();
        pending.dispose();
      });
    };
    const response = (label: string) => [
      fauxAssistantMessage(
        fauxToolCall(
          "process_start",
          {
            command: `printf '${label}:%s:%s' "$PWD" "$PI_SESSION_ID"`,
            description: `${label} process`,
          },
          { id: `${label}-start` },
        ),
      ),
      fauxAssistantMessage(
        fauxToolCall(
          "codemode",
          { code: 'text(await tools.process_wait({id:"process-1"}));' },
          { id: `${label}-result` },
        ),
      ),
      fauxAssistantMessage(`${label} handoff`),
    ];
    const labels = ["explore", "review", "nested"];
    const harness = await createManagedSessionHarness(
      labels.flatMap(response),
      {
        extensionFactories: [
          sandbox,
          context,
          processes,
          captureMode,
          createCodemodeExtension({ mode: "on" }),
        ],
      },
    );
    const runtime = new SubagentRuntime(
      {
        events: parentBus,
        getActiveTools: () => [
          "bash",
          "codemode",
          "process_start",
          "process_wait",
          "process_inspect",
          "process_stop",
        ],
      } as never,
      {
        createSession: harness.createSession,
        modelPresets: {
          low: {
            model: `${MANAGED_TEST_PROVIDER}/${MANAGED_TEST_MODEL}`,
            thinking: "low",
          },
        },
      },
    );
    const publicContext = {
      ...managedSessionContext(harness),
      cwd: workspace,
    } as never;

    try {
      await expect(
        runtime.runPublicAgent({
          type: "Explore",
          prompt: "explore process",
          cwd: workspace,
          ctx: publicContext,
        }),
      ).resolves.toMatchObject({ result: "explore handoff" });
      await expect(
        runtime.runPublicAgent({
          type: "Review",
          prompt: "review process",
          cwd: workspace,
          ctx: publicContext,
        }),
      ).resolves.toMatchObject({ result: "review handoff" });

      const parent = runtime.queue({
        owner: "public-tool",
        type: "Review",
        description: "nested parent",
        cwd: workspace,
      });
      await expect(
        runtime.runExploreTool(
          parent,
          { question: "run nested process", breadth: "quick" },
          publicContext,
        ),
      ).resolves.toMatchObject({
        content: [expect.objectContaining({ text: "nested handoff" })],
      });

      expect(harness.sessions).toHaveLength(labels.length);
      expect(new Set(harness.eventBuses).size).toBe(labels.length);
      expect(harness.eventBuses).not.toContain(parentBus);
      expect(childModes).toEqual([
        { enabled: false, writeMode: "repository-read-only" },
        { enabled: false, writeMode: "repository-read-only" },
        { enabled: false, writeMode: "repository-read-only" },
      ]);
      for (const [index, session] of harness.sessions.entries()) {
        const label = labels[index]!;
        const result = session.messages.find(
          (message) =>
            message.role === "toolResult" &&
            message.toolCallId === `${label}-result`,
        );
        expect(result).toMatchObject({
          isError: false,
          content: expect.arrayContaining([
            expect.objectContaining({
              type: "text",
              text: expect.stringContaining(`${label}:${canonicalWorkspace}:`),
            }),
          ]),
        });
      }
    } finally {
      await runtime.dispose();
      parentMode.dispose();
    }
  });
});
