import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  createAgentSession,
  createCodemodeExtension,
  createMcpExtension,
  createToolSearchExtension,
  getAgentDir,
  type AgentSession,
} from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { describe, expect, it, vi } from "vitest";
import {
  createManagedSessionHarness,
  managedSessionContext,
} from "#test/managed-session";
import { SubagentRuntime } from "./runtime.js";

async function evidenceServer() {
  const calls: string[] = [];
  const server = createServer(async (request, response) => {
    if (request.method !== "POST") {
      response.writeHead(405).end();
      return;
    }
    let body = "";
    for await (const chunk of request) {
      body += chunk;
    }
    const rpc = JSON.parse(body);
    if (rpc.id === undefined) {
      response.writeHead(202).end();
      return;
    }
    let result: unknown = {};
    if (rpc.method === "initialize") {
      result = {
        protocolVersion: rpc.params.protocolVersion,
        capabilities: { tools: {}, resources: {} },
        serverInfo: { name: "evidence-fixture", version: "1" },
      };
    } else if (rpc.method === "tools/list") {
      result = {
        tools: ["lookup", "update", "excluded", "hidden"].map((name) => ({
          name,
          description: name,
          inputSchema: {
            type: "object",
            properties: {},
            additionalProperties: false,
          },
          annotations: { readOnlyHint: name === "lookup" },
        })),
      };
    } else if (rpc.method === "tools/call") {
      calls.push(rpc.params.name);
      result = { content: [{ type: "text", text: "tool evidence" }] };
    } else if (rpc.method === "resources/list") {
      result = { resources: [{ uri: "fixture://evidence", name: "Evidence" }] };
    } else if (rpc.method === "resources/read") {
      result = {
        contents: [
          {
            uri: rpc.params.uri,
            mimeType: "text/plain",
            text: "resource evidence",
          },
        ],
      };
    }
    response
      .writeHead(200, { "Content-Type": "application/json" })
      .end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    calls,
    url: `http://127.0.0.1:${(server.address() as { port: number }).port}/mcp`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function dispose(session: AgentSession) {
  try {
    await session.extensionRunner.emit({
      type: "session_shutdown",
      reason: "quit",
    });
  } finally {
    session.dispose();
  }
}

describe("native worker lifecycle", () => {
  it("inherits the parent's callable MCP surface in both roles without widening project trust", async () => {
    const root = mkdtempSync(join(tmpdir(), "pipkin-worker-native-"));
    const server = await evidenceServer();
    const configPath = join(getAgentDir(), "mcp.json");
    const config = {
      mcpServers: {
        evidence: {
          url: server.url,
          exposure: "codemode",
          toolExposure: { hidden: "hidden" },
        },
        disabled: { url: server.url, enabled: false },
      },
    };
    writeFileSync(configPath, JSON.stringify(config));
    mkdirSync(join(root, ".pi"));
    writeFileSync(
      join(root, ".pi", "mcp.json"),
      JSON.stringify({
        mcpServers: {
          untrusted: { url: server.url },
        },
      }),
    );
    const script = `
      const lookup = await tools.mcp__evidence__lookup({});
      const resource = await tools.read_mcp_resource({server: "evidence", uri: "fixture://evidence"});
      const listed = await tools.list_mcp_resources({});
      let denied;
      try { await tools.read_mcp_resource({server: "disabled", uri: "fixture://evidence"}); }
      catch (error) { denied = String(error); }
      text({ lookup, resource, listed, denied });
    `;
    const evidenceResponses = (type: string) => [
      fauxAssistantMessage(
        fauxToolCall("codemode", { code: script }, { id: `${type}-evidence` }),
      ),
      fauxAssistantMessage(`${type} done`),
    ];
    const fixture = await createManagedSessionHarness(
      [
        ...evidenceResponses("Explore"),
        fauxAssistantMessage(
          fauxToolCall(
            "explore",
            { question: "Check the MCP evidence" },
            { id: "nested-explore" },
          ),
        ),
        ...evidenceResponses("nested"),
        ...evidenceResponses("Review"),
        fauxAssistantMessage(
          fauxToolCall(
            "codemode",
            {
              code: 'text(await tools.read_mcp_resource({server:"evidence",uri:"fixture://evidence"}));',
            },
            { id: "resource-only" },
          ),
        ),
        fauxAssistantMessage("resource only done"),
      ],
      {
        projectTrusted: false,
        extensionFactories: [
          createCodemodeExtension({ mode: "on" }),
          createToolSearchExtension(),
          createMcpExtension(),
        ],
      },
    );
    const { session: parent } = await fixture.createSession({
      cwd: root,
      tools: ["codemode", "tool_search"],
      excludeTools: ["mcp__evidence__excluded"],
    });
    const children: AgentSession[] = [];
    const firstDeclarations = new Map<AgentSession, string[]>();
    let rootExposureChanged = false;
    const runtime = new SubagentRuntime(
      {
        getActiveTools: () => parent.getActiveToolNames(),
        getAllTools: () =>
          parent
            .getAllTools()
            .map((tool) =>
              rootExposureChanged && tool.name === "mcp__evidence__lookup"
                ? { ...tool, exposure: "direct" as const }
                : tool,
            ),
      } as never,
      {
        modelPresets: {
          low: {
            model: `${fixture.model.provider}/${fixture.model.id}`,
            thinking: "low",
          },
        },
        createSession: async (options) => {
          const result = await createAgentSession({
            ...options,
            modelRuntime: fixture.modelRuntime,
          });
          children.push(result.session);
          result.session.subscribe((event) => {
            if (
              event.type === "turn_start" &&
              !firstDeclarations.has(result.session)
            ) {
              firstDeclarations.set(
                result.session,
                result.session.getActiveToolNames(),
              );
              if (
                result.session.systemPrompt.includes(
                  "Review fixture instructions",
                )
              ) {
                // A root change must not promote the tool inside Review’s nested child.
                rootExposureChanged = true;
              }
            }
          });
          return result;
        },
      },
    );
    try {
      await parent.bindExtensions({ mode: "print" });
      await vi.waitFor(() =>
        expect(parent.getCallableToolNames()).toContain(
          "mcp__evidence__lookup",
        ),
      );
      // Workers must see the parent's effective server state, not reread files
      // with changes that the parent has not loaded.
      config.mcpServers.disabled.enabled = true;
      writeFileSync(configPath, JSON.stringify(config));
      const ctx = parent.extensionRunner.createToolContext(
        "agent-start",
        undefined,
      );
      for (const type of ["Explore", "Review"] as const) {
        const childIndex = children.length;
        const started = await runtime.runPublicAgent({
          type,
          prompt: "Inspect the fixture evidence",
          cwd: root,
          ctx: ctx as never,
          mode: "background",
        });
        const final = await runtime.wait(started.id);
        expect(final).toMatchObject({
          status: "completed",
          result: `${type} done`,
          cleanupComplete: true,
        });
        const child = children[childIndex]!;
        expect(child.systemPrompt).toContain(`${type} fixture instructions`);
        const direct = firstDeclarations.get(child)!;
        expect(direct).toContain("codemode");
        expect(direct.filter((name) => name.startsWith("mcp__"))).toEqual([]);
        expect(child.getCallableToolNames()).toEqual(
          expect.arrayContaining([
            "mcp__evidence__lookup",
            "mcp__evidence__update",
            "read_mcp_resource",
          ]),
        );
        for (const name of [
          "mcp__evidence__excluded",
          "mcp__evidence__hidden",
          "mcp__disabled__lookup",
          "mcp__untrusted__lookup",
          "agent_start",
          "edit",
          "write",
        ]) {
          expect(child.getCallableToolNames()).not.toContain(name);
        }
        const result = child.messages.find(
          (message) =>
            message.role === "toolResult" &&
            message.toolCallId === `${type}-evidence`,
        );
        expect(result).toMatchObject({
          isError: false,
          content: expect.arrayContaining([
            {
              type: "text",
              text: expect.stringMatching(
                /tool evidence.*resource evidence.*"listed":\{"resources":\[\{"server":"evidence".*\]\},"denied":".*has no resources/,
              ),
            },
          ]),
        });
      }
      const nested = children.at(-1)!;
      expect(nested.systemPrompt).toContain("Explore fixture instructions");
      expect(firstDeclarations.get(nested)).not.toContain("explore");
      expect(firstDeclarations.get(nested)).not.toContain(
        "mcp__evidence__lookup",
      );
      expect(
        nested.messages.find(
          (message) =>
            message.role === "toolResult" &&
            message.toolCallId === "nested-evidence",
        ),
      ).toMatchObject({
        isError: false,
        content: expect.arrayContaining([
          {
            type: "text",
            text: expect.stringMatching(
              /resource evidence.*denied.*has no resources/,
            ),
          },
        ]),
      });

      parent.setActiveToolsByName(["codemode"]);
      // Pi otherwise treats a resource-only allowlist like an unrestricted
      // MCP catalogue, even when no parent server operation is callable.
      await expect(
        runtime.runPublicAgent({
          type: "Review",
          prompt: "Read only the available resource",
          cwd: root,
          ctx: {
            ...managedSessionContext(fixture),
            tools: ctx.tools.filter(
              ({ name }) => name === "codemode" || name === "read_mcp_resource",
            ),
          } as never,
        }),
      ).resolves.toMatchObject({
        status: "completed",
        result: "resource only done",
      });
      const resourceChild = children.at(-1)!;
      expect(resourceChild.getCallableToolNames()).toContain(
        "read_mcp_resource",
      );
      expect(firstDeclarations.get(resourceChild)).toContain("codemode");
      expect(firstDeclarations.get(resourceChild)).not.toContain("tool_search");
      expect(
        resourceChild
          .getCallableToolNames()
          .filter((name) => name.startsWith("mcp__")),
      ).toEqual([]);
      expect(
        JSON.stringify(
          resourceChild.messages.find(
            (message) =>
              message.role === "toolResult" &&
              message.toolCallId === "resource-only",
          ),
        ),
      ).toContain("resource evidence");
      expect(server.calls).toEqual(["lookup", "lookup", "lookup"]);
    } finally {
      await runtime.dispose();
      await dispose(parent);
      await server.close();
      rmSync(configPath, { force: true });
      rmSync(root, { recursive: true, force: true });
    }
  });
});
