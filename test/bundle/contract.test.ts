import {
  AgentSessionRuntime,
  createAgentSession,
  createCodemodeExtension,
  createMcpExtension,
  createToolSearchExtension,
  DefaultResourceLoader,
  ExtensionRunner,
  ModelRegistry,
  ModelRuntime,
  runPrintMode,
  SessionManager,
  SettingsManager,
  createEventBus,
  initTheme,
  type Extension,
  type LoadExtensionsResult,
  type Theme,
  type ToolRenderers,
} from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import {
  createManagedSessionHarness,
  useLocalFixtureExecution,
} from "../support/managed-session.ts";
import { createServer } from "node:http";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { undocumentedSchemaProperties } from "../support/schema-descriptions.js";
import { success } from "../../src/extensions/browser/results.js";
import {
  expectedCommands,
  expectedExtensions,
  expectedTools,
  expectedDirectTools,
} from "./inventory.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const manifest = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const safetyPaths = [
  "src/extensions/sandbox/index.ts",
  "src/extensions/readonly/index.ts",
];
const managedGlobalSymbols = [
  "pipkin:sandbox:bash",
  "pipkin:lsp:pool",
  "pipkin:lsp:unavailable-warnings",
].map(Symbol.for);

type BundleFixture = {
  agentDir: string;
  cwd: string;
  eventBus: ReturnType<typeof createEventBus>;
  loader: DefaultResourceLoader;
  result: LoadExtensionsResult;
  dispose: () => Promise<void>;
};
const fixtures: BundleFixture[] = [];
afterEach(async () => {
  while (fixtures.length) {
    await fixtures.pop()?.dispose();
  }
});

function snapshotGlobalSymbols() {
  const scope = globalThis as Record<symbol, unknown>;
  return managedGlobalSymbols.map((symbol) => ({
    symbol,
    exists: Object.hasOwn(scope, symbol),
    value: scope[symbol],
  }));
}
async function loadBundle(
  options: {
    nativeFactories?: boolean;
    additionalPaths?: string[];
    packageRoot?: string;
    mcp?: Record<string, unknown>;
  } = {},
): Promise<BundleFixture> {
  const agentDir = mkdtempSync(join(tmpdir(), "pipkin-bundle-"));
  const cwd = join(agentDir, "workspace");
  mkdirSync(cwd);
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  const exitListeners = new Set(process.listeners("exit"));
  const globals = snapshotGlobalSymbols();
  const eventBus = createEventBus();
  const configPath = join(agentDir, "pipkin/config.json");
  mkdirSync(dirname(configPath), { recursive: true });
  writeFileSync(configPath, JSON.stringify({ nickname: "Pipkin" }));
  if (options.mcp) {
    writeFileSync(
      join(agentDir, "mcp.json"),
      JSON.stringify({ mcpServers: options.mcp }),
    );
  }
  process.env.PI_CODING_AGENT_DIR = agentDir;
  const dispose = async () => {
    eventBus.clear();
    for (const listener of process.listeners("exit")) {
      if (!exitListeners.has(listener)) {
        process.removeListener("exit", listener);
      }
    }
    const scope = globalThis as Record<symbol, unknown>;
    for (const { symbol, exists, value } of globals) {
      if (exists) {
        scope[symbol] = value;
      } else {
        delete scope[symbol];
      }
    }
    if (previousAgentDir === undefined) {
      delete process.env.PI_CODING_AGENT_DIR;
    } else {
      process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    }
    rmSync(agentDir, { recursive: true, force: true });
  };
  try {
    const loader = new DefaultResourceLoader({
      cwd,
      agentDir,
      eventBus,
      settingsManager: SettingsManager.inMemory(),
      additionalExtensionPaths: [
        options.packageRoot ?? ROOT,
        ...(options.additionalPaths ?? []),
      ],
      extensionFactories: options.nativeFactories
        ? [
            {
              name: "codemode",
              replaceable: true,
              factory: createCodemodeExtension({ mode: "on" }),
            },
            {
              name: "tool_search",
              replaceable: true,
              factory: createToolSearchExtension(),
            },
            { name: "mcp", replaceable: true, factory: createMcpExtension() },
          ]
        : [],
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
    });
    await loader.reload();
    const fixture = {
      agentDir,
      cwd,
      eventBus,
      loader,
      result: loader.getExtensions(),
      dispose,
    };
    fixtures.push(fixture);
    return fixture;
  } catch (error) {
    await dispose();
    throw error;
  }
}
function relativeExtensionPath(extension: Extension) {
  return relative(ROOT, extension.resolvedPath);
}
function provenanceMap(
  extensions: readonly Extension[],
  key: "tools" | "commands" | "messageRenderers" | "entryRenderers",
) {
  const sources = new Map<string, string[]>();
  for (const extension of extensions) {
    if (key === "tools" || key === "commands") {
      for (const [name, registration] of extension[key]) {
        sources.set(name, [
          ...(sources.get(name) ?? []),
          relative(ROOT, registration.sourceInfo.path),
        ]);
      }
    } else {
      for (const name of extension[key]?.keys() ?? []) {
        sources.set(name, [
          ...(sources.get(name) ?? []),
          relativeExtensionPath(extension),
        ]);
      }
    }
  }
  return Object.fromEntries(
    [...sources].sort(([a], [b]) => a.localeCompare(b)),
  );
}
function expectedProvenance(expected: Record<string, string>) {
  return Object.fromEntries(
    Object.entries(expected).map(([name, owner]) => [
      name,
      [`src/extensions/${owner}/index.ts`],
    ]),
  );
}
async function createBundleRunner(
  fixture: BundleFixture,
  extensions = fixture.result.extensions,
  reason: "startup" | "reload" = "startup",
) {
  const modelRuntime = await ModelRuntime.create({
    authPath: join(fixture.agentDir, "auth.json"),
    modelsPath: join(fixture.agentDir, "models.json"),
  });
  const runner = new ExtensionRunner(
    extensions,
    fixture.result.runtime,
    fixture.cwd,
    SessionManager.inMemory(fixture.cwd),
    new ModelRegistry(modelRuntime),
  );
  const errors: string[] = [];
  const sendMessage = vi.fn();
  runner.onError((error) =>
    errors.push(`${error.extensionPath}: ${error.error}`),
  );
  runner.bindCore(
    {
      sendMessage,
      sendUserMessage: () => {},
      appendEntry: () => {},
      appendUsage: () => {},
      setSessionName: () => {},
      getSessionName: () => undefined,
      setLabel: () => {},
      getActiveTools: () => [],
      getAllTools: () => [],
      setActiveTools: () => {},
      refreshTools: () => {},
      getCommands: () => [],
      setModel: async () => false,
      getThinkingLevel: () => "off",
      setThinkingLevel: () => {},
      getSettings: () => ({}),
    },
    {
      getModel: () => undefined,
      getScopedModels: () => [],
      isIdle: () => true,
      isProjectTrusted: () => true,
      getSignal: () => undefined,
      abort: () => {},
      hasPendingMessages: () => false,
      shutdown: () => {},
      getContextUsage: () => undefined,
      compact: () => {},
      getSystemPrompt: () => "",
    },
  );
  await runner.emit({ type: "session_start", reason });
  return { runner, errors, sendMessage };
}
async function nativeSession(
  fixture: BundleFixture,
  defaultTools = ["+codemode", "+tool_search"],
  tools?: string[],
  bind = true,
  sessionManager = SessionManager.inMemory(fixture.cwd),
) {
  const { faux, model, modelRuntime } = await createManagedSessionHarness([]);
  const settingsManager = SettingsManager.inMemory({
    defaultTools,
    codemode: { mode: "on" },
  });
  const { session } = await createAgentSession({
    cwd: fixture.cwd,
    agentDir: fixture.agentDir,
    model,
    modelRuntime,
    resourceLoader: fixture.loader,
    sessionManager,
    settingsManager,
    tools,
  });
  const errors: string[] = [];
  const notices: string[] = [];
  session.extensionRunner.onError((error) => errors.push(error.error));
  if (bind) {
    await session.bindExtensions({
      mode: "print",
      uiContext: {
        notify: (message: string) => notices.push(message),
      } as never,
    });
  }
  session.agent.streamFunction = faux.streamSimple;
  const prompt = async (
    calls: Array<{
      name: string;
      args: Parameters<typeof fauxToolCall>[1];
      id: string;
    }>,
  ) => {
    faux.setResponses([
      ...calls.map(({ name, args, id }) =>
        fauxAssistantMessage(fauxToolCall(name, args, { id }), {
          stopReason: "toolUse",
        }),
      ),
      fauxAssistantMessage("acknowledged"),
    ]);
    await session.prompt("synthetic fixture request");
    return sessionManager
      .buildSessionContext()
      .messages.filter((message) => message.role === "toolResult");
  };
  const dispose = async () => {
    await session.extensionRunner.emit({
      type: "session_shutdown",
      reason: "quit",
    });
    session.dispose();
  };
  const runJson = async () => {
    const runtime = new AgentSessionRuntime(
      session,
      {
        cwd: fixture.cwd,
        agentDir: fixture.agentDir,
        modelRuntime,
        settingsManager,
        resourceLoader: fixture.loader,
        diagnostics: [],
      },
      async () => {
        throw new Error("The print fixture does not replace sessions");
      },
    );
    faux.setResponses([
      fauxAssistantMessage("acknowledged"),
      fauxAssistantMessage("acknowledged"),
    ]);
    return runPrintMode(runtime, {
      mode: "json",
      messages: ["first", "second"],
    });
  };
  return {
    session,
    sessionManager,
    errors,
    notices,
    prompt,
    dispose,
    runJson,
  };
}

// A stateless local protocol fixture, connected by Pi's real MCP transport.
async function fakeMcpServer() {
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
    let result: unknown;
    if (rpc.method === "initialize") {
      result = {
        protocolVersion: rpc.params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "fixture", version: "1" },
      };
    } else if (rpc.method === "tools/list") {
      result = {
        tools: ["echo", "forbidden"].map((name) => ({
          name,
          description: `Fixture ${name}`,
          inputSchema: {
            type: "object",
            properties: {},
            additionalProperties: false,
          },
        })),
      };
    } else if (rpc.method === "tools/call") {
      calls.push(rpc.params.name);
      result = {
        content: [{ type: "text", text: "native MCP fixture called" }],
      };
    } else {
      result = {};
    }
    response
      .writeHead(200, { "Content-Type": "application/json" })
      .end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result }));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("fixture failed to bind");
  }
  return {
    url: `http://127.0.0.1:${address.port}/mcp`,
    calls,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  };
}
describe("Pipkin bundle", () => {
  it("sends Babysit status as visible Markdown without starting a model turn", async () => {
    const { runner, errors, sendMessage } = await createBundleRunner(
      await loadBundle(),
    );
    try {
      await runner
        .getCommand("babysit")!
        .handler("status", runner.createCommandContext());
      expect(sendMessage).toHaveBeenCalledExactlyOnceWith(
        {
          customType: "babysit",
          content: "**Babysit:** No active watch.",
          display: true,
        },
        { triggerTurn: false },
      );
      expect(errors).toEqual([]);
    } finally {
      await runner.emit({ type: "session_shutdown", reason: "quit" });
    }
  });

  it("loads the fixed complete manifest inventory with source provenance", async () => {
    const fixture = await loadBundle();
    expect(manifest.pi.extensions).toEqual(expectedExtensions);
    expect(fixture.result.errors).toEqual([]);
    expect(fixture.result.extensions.map(relativeExtensionPath)).toEqual(
      expectedExtensions.map((path) => path.slice(2)),
    );
    for (const extension of fixture.result.extensions) {
      expect(relative(ROOT, extension.sourceInfo.path)).toBe(
        relativeExtensionPath(extension),
      );
    }
    expect(provenanceMap(fixture.result.extensions, "tools")).toEqual(
      expectedProvenance(expectedTools),
    );
    expect(provenanceMap(fixture.result.extensions, "commands")).toEqual(
      expectedProvenance(expectedCommands),
    );
    expect(
      provenanceMap(fixture.result.extensions, "messageRenderers"),
    ).toEqual(expectedProvenance({}));
    expect(provenanceMap(fixture.result.extensions, "entryRenderers")).toEqual(
      expectedProvenance({
        "pipkin.context.compaction-failure.v1": "context",
        "pipkin.context.pruning.v1": "context",
      }),
    );
    const readonly = fixture.result.extensions.find(
      (extension) => relativeExtensionPath(extension) === safetyPaths[1],
    );
    expect([...readonly!.shortcuts.keys()]).toEqual(["ctrl+r"]);
  });

  it("keeps safety startup/reload ordered and Bash directly declared", async () => {
    const fixture = await loadBundle();
    for (const reason of ["startup", "reload"] as const) {
      const safety = fixture.result.extensions.filter((extension) =>
        safetyPaths.includes(relativeExtensionPath(extension)),
      );
      expect(safety.map(relativeExtensionPath)).toEqual(safetyPaths);
      const { runner, errors } = await createBundleRunner(
        fixture,
        safety,
        reason,
      );
      const calls: string[] = [];
      for (const extension of safety) {
        const handlers = extension.handlers.get("tool_call");
        expect(handlers).toBeDefined();
        extension.handlers.set(
          "tool_call",
          handlers?.map((handler) => async (...args: unknown[]) => {
            calls.push(relativeExtensionPath(extension));
            return handler(...args);
          }) ?? [],
        );
      }
      await runner.emitToolCall({
        type: "tool_call",
        toolCallId: `safety-${reason}`,
        toolName: "fixture",
        input: {},
      });
      expect(calls).toEqual(safetyPaths);
      const bash = safety[0]?.tools.get("bash")?.definition;
      expect(bash).toMatchObject({
        name: "bash",
        exposure: "direct",
        namespace: { name: "execution" },
      });
      expect(bash?.parameters).toHaveProperty("properties.presentation");
      expect(bash?.outputSchema).toBeDefined();
      await runner.emit({ type: "session_shutdown", reason: "reload" });
      expect(errors).toEqual([]);
      await fixture.loader.reload();
      fixture.result = fixture.loader.getExtensions();
      expect(fixture.result.errors).toEqual([]);
    }
  });

  it("owns public inventory, descriptions, renderers, and exposure independently of production Guidance", async () => {
    const fixture = await loadBundle();
    const { runner, errors } = await createBundleRunner(fixture);
    const definitions = runner
      .getAllRegisteredTools()
      .map(({ definition }) => definition);
    expect(definitions.map(({ name }) => name).sort()).toEqual(
      [...Object.keys(expectedTools), "bash"].sort(),
    );
    for (const definition of definitions) {
      expect(definition.namespace?.description?.trim()).toBeTruthy();
      expect(
        undocumentedSchemaProperties(definition.parameters),
        definition.name,
      ).toEqual([]);
      if (definition.name.startsWith("lsp_")) {
        expect(definition.outputSchema, definition.name).toBeDefined();
      }
      expect(definition.exposure).toBe(
        expectedDirectTools.includes(definition.name) ? "direct" : "deferred",
      );
      expect(definition.renderCall).toBeTypeOf("function");
      expect(definition.renderResult).toBeTypeOf("function");
      expect(definition.description.trim()).toBeTruthy();
      expect(definition.promptSnippet).toBeUndefined();
      expect(definition.promptGuidelines).toBeUndefined();
    }
    expect(errors).toEqual([]);
    await runner.emit({ type: "session_shutdown", reason: "quit" });
  });

  it("drives the codemode clock from execution events and clears it at lifecycle boundaries", async () => {
    const fixture = await loadBundle();
    const { runner, errors } = await createBundleRunner(fixture);
    initTheme("dark");
    runner.setUIContext(undefined, "tui");
    vi.useFakeTimers();
    try {
      const renderer = runner.resolveToolRenderers(
        "codemode",
        () => undefined,
      )!;
      const theme = {
        fg: (_color: string, value: string) => value,
        bold: (value: string) => value,
      } as Theme;
      const context: Parameters<NonNullable<ToolRenderers["renderCall"]>>[2] = {
        toolCallId: "clock-call",
        lastComponent: undefined,
        cwd: fixture.cwd,
        argsComplete: true,
        showImages: true,
        isError: false,
        args: {},
        state: {},
        invalidate: vi.fn(),
        isPartial: true,
        executionStarted: true,
        expanded: false,
        durationMs: undefined,
        outputPad: 0,
        keyText: () => "",
        keyHint: () => "",
      };
      const render = () =>
        renderer.renderCall!({}, theme, context)
          .render(200)
          .join("\n")
          .trimEnd();
      const start = () =>
        runner.emit({
          type: "tool_execution_start",
          toolCallId: context.toolCallId,
          toolName: "codemode",
          args: {},
        });
      await start();
      expect(render()).toContain("· 0s");
      vi.advanceTimersByTime(2000);
      expect(context.invalidate).toHaveBeenCalledTimes(2);
      expect(render()).toContain("· 2s");
      await runner.emit({
        type: "tool_execution_end",
        toolCallId: context.toolCallId,
        toolName: "codemode",
        result: { content: [], details: {} },
        isError: false,
      });
      expect(render()).toBe("codemode");
      await start();
      await runner.emit({ type: "session_start", reason: "reload" });
      expect(render()).toBe("codemode");
      await start();
      await runner.emit({ type: "session_shutdown", reason: "quit" });
      expect(render()).toBe("codemode");
      expect(vi.getTimerCount()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      vi.useRealTimers();
      await runner.emit({ type: "session_shutdown", reason: "quit" });
    }
  });

  it("installs the UI renderer resolver without replacing tool definitions", async () => {
    const { runner, errors } = await createBundleRunner(
      await loadBundle({ nativeFactories: true }),
    );
    try {
      const definitions = runner.getAllRegisteredTools();
      const definition = (name: string) =>
        definitions.find((tool) => tool.definition.name === name)?.definition;
      const resolve = (name: string) =>
        runner.resolveToolRenderers(name, () => definition(name));

      expect(resolve("codemode")?.renderCall).toBeTypeOf("function");
      expect(resolve("codemode")?.renderCall).not.toBe(
        definition("codemode")?.renderCall,
      );
      expect(resolve("mcp__disconnected__query")?.renderResult).toBeTypeOf(
        "function",
      );
      expect(resolve("process_start")?.renderResult).toBe(
        definition("process_start")?.renderResult,
      );
      expect(errors).toEqual([]);
    } finally {
      await runner.emit({ type: "session_shutdown", reason: "quit" });
    }
  });

  it("exports native scripts and MCP arguments without permanently recording transient call labels", async () => {
    const fixture = await loadBundle({ nativeFactories: true });
    const host = await nativeSession(
      fixture,
      undefined,
      undefined,
      true,
      SessionManager.create(fixture.cwd, join(fixture.agentDir, "sessions")),
    );
    initTheme("dark");
    const code = "const exportProof = 1; text(exportProof);";
    const query = `${"prefix ".repeat(50)}MCP_EXPANDED_ONLY`;
    try {
      host.sessionManager.appendMessage(
        fauxAssistantMessage([
          fauxToolCall("codemode", { code }, { id: "export-code" }),
          fauxToolCall(
            "mcp__disconnected__query",
            { query },
            { id: "export-mcp" },
          ),
        ]),
      );
      for (const [toolCallId, toolName, text, details] of [
        [
          "export-code",
          "codemode",
          "Script completed\nWall time 1.0 seconds\nOutput:\n",
          {
            calls: [
              {
                id: "export-code/1",
                name: "models.classify",
                args: '{"question":"classify"}',
                status: "ok",
                cost: 0.001,
              },
              {
                id: "export-code/2",
                name: "write",
                args: '{"path":"a"}',
                status: "error",
                error: "Detailed nested failure.",
              },
            ],
          },
        ],
        [
          "export-mcp",
          "mcp__disconnected__query",
          "Historical result.",
          undefined,
        ],
      ] as const) {
        host.sessionManager.appendMessage({
          role: "toolResult",
          toolCallId,
          toolName,
          content: [{ type: "text", text }],
          details,
          isError: false,
          timestamp: Date.now(),
        });
      }
      const html = readFileSync(
        await host.session.exportToHtml(join(fixture.cwd, "export.html")),
        "utf8",
      );
      const encoded =
        /<script id="session-data" type="application\/json">([^<]*)<\/script>/.exec(
          html,
        )?.[1];
      if (!encoded) {
        throw new Error("Missing exported session data");
      }
      const exported = JSON.parse(
        Buffer.from(encoded, "base64").toString("utf8"),
      );
      const codeRow = exported.renderedTools["export-code"];
      const mcpRow = exported.renderedTools["export-mcp"];
      expect(codeRow.callHtml).not.toContain("Running script");
      expect(codeRow.callHtml).not.toContain("Preparing script");
      expect(mcpRow.callHtml).not.toContain("Calling MCP tool");
      expect(mcpRow.callHtml).not.toContain("MCP_EXPANDED_ONLY");
      expect(codeRow.resultHtmlCollapsed).not.toContain("exportProof");
      expect(codeRow.resultHtmlExpanded.replace(/<[^>]*>/g, "")).toContain(
        code,
      );
      expect(codeRow.resultHtmlExpanded).toContain("Detailed nested failure.");
      expect(codeRow.resultHtmlExpanded).not.toContain("$0.0010");
      expect(mcpRow.resultHtmlExpanded).toContain("MCP_EXPANDED_ONLY");
      expect(mcpRow.resultHtmlExpanded).toContain("Historical result.");
    } finally {
      await host.dispose();
    }
  });

  it("adds single strategic structured sections to parent and role prompts without replacing the prompt", async () => {
    const fixture = await loadBundle();
    const guidance = fixture.result.extensions.filter(
      (extension) =>
        relativeExtensionPath(extension) === "src/extensions/guidance/index.ts",
    );
    const { runner, errors } = await createBundleRunner(fixture, guidance);
    const base = "Pi base instructions\n\nReview role instructions";
    const { systemPromptOptions } = await runner.emitBeforeAgentStart(
      { messageType: "user", prompt: "task" },
      {
        customPrompt: base,
        cwd: fixture.cwd,
        selectedTools: ["read"],
        sections: { host: "Host section" },
      },
    );
    expect(systemPromptOptions.forceSystemPrompt).toBeUndefined();
    expect(systemPromptOptions.customPrompt).toBe(base);
    expect(systemPromptOptions.sections).toEqual({
      host: "Host section",
      pipkin_strategy: expect.stringMatching(/\S/),
      external_content_authority: expect.stringMatching(/\S/),
    });
    expect(errors).toEqual([]);
    await runner.emit({ type: "session_shutdown", reason: "quit" });
  });

  it("retains the native MCP owner even with no configured servers and preserves built-ins", async () => {
    const fixture = await loadBundle({ nativeFactories: true });
    expect(fixture.result.errors).toEqual([]);
    expect(
      fixture.result.extensions.some(
        (extension) => extension.path === "<inline:mcp>",
      ),
    ).toBe(true);
    const host = await nativeSession(fixture);
    try {
      expect(host.session.getActiveToolNames()).toEqual(
        expect.arrayContaining([
          "read",
          "edit",
          "write",
          "bash",
          "codemode",
          "tool_search",
        ]),
      );
      expect(
        host.session
          .getActiveToolNames()
          .filter(
            (name) => name === "bash" || Object.hasOwn(expectedTools, name),
          )
          .sort(),
      ).toEqual([...expectedDirectTools].sort());
      const commands = host.session.extensionRunner
        .getRegisteredCommands()
        .filter((command) => command.name === "mcp");
      expect(commands).toHaveLength(1);
      expect(commands[0]?.sourceInfo.path).not.toContain("src/extensions");
      expect(
        host.session.extensionRunner
          .getRegisteredCommands()
          .some((command) => command.name === "mcp-auth"),
      ).toBe(false);
      await host.session.prompt("/mcp");
      expect(host.notices).toContainEqual(
        expect.stringContaining("No MCP servers configured"),
      );
      expect(host.errors).toEqual([]);
    } finally {
      await host.dispose();
    }
  });

  it("discovers/activates a deferred tool, invokes it directly, and calls it from native codemode", async () => {
    const fixture = await loadBundle({ nativeFactories: true });
    const host = await nativeSession(fixture);
    try {
      expect(host.session.getActiveToolNames()).not.toContain("lsp_status");
      expect(
        host.session.extensionRunner
          .getAllRegisteredTools()
          .some(({ definition }) => definition.name === "lsp"),
      ).toBe(false);
      const results = await host.prompt([
        {
          name: "codemode",
          args: {
            code: 'text(await tools.lsp_status({})); text(await tools.lsp_definition({file:"missing.ts",position:{line:1,column:1}}));',
          },
          id: "nested",
        },
        {
          name: "tool_search",
          args: { query: "+lsp_status +lsp_definition" },
          id: "search",
        },
        { name: "lsp_status", args: {}, id: "direct" },
        {
          name: "lsp_definition",
          args: { file: "missing.ts", position: { line: 1, column: 1 } },
          id: "rejected",
        },
      ]);
      expect(host.session.getActiveToolNames()).toContain("lsp_status");
      const rejected = results.find(
        (result) => result.toolCallId === "rejected",
      );
      expect(rejected).toMatchObject({ isError: true });
      expect(rejected?.content).toEqual([
        { type: "text", text: expect.stringContaining('"not_found"') },
      ]);
      expect(
        JSON.stringify(
          results.find((result) => result.toolCallId === "nested")?.content,
        ),
      ).toContain("not_found");
      expect(
        results.find((result) => result.toolCallId === "direct"),
      ).toMatchObject({ isError: false });
      expect(
        results.find((result) => result.toolCallId === "nested"),
      ).toMatchObject({
        isError: false,
        nestedCalls: {
          calls: [
            expect.objectContaining({ name: "lsp_status", status: "ok" }),
            expect.objectContaining({
              name: "lsp_definition",
              status: "error",
            }),
          ],
        },
      });
      expect(host.errors).toEqual([]);
    } finally {
      await host.dispose();
    }
  });

  it("recovers Bash evidence and a process accepted by a codemode script that later throws", async () => {
    const fixture = await loadBundle({ nativeFactories: true });
    const host = await nativeSession(fixture);
    try {
      await useLocalFixtureExecution(host.session);
      const results = await host.prompt([
        {
          name: "codemode",
          id: "lost-script",
          args: {
            code: `
          const failed = await tools.bash({command:"printf nested-failure; exit 9", presentation:"status"});
          if (failed.ok || failed.execution.exitCode !== 9 || !failed.output.includes("nested-failure")) throw new Error("bad failure data");
          await tools.process_start({command:"printf lost-process",description:"recover lost job"});
          throw new Error("enclosing script failed");
        `,
          },
        },
        {
          name: "codemode",
          id: "recover-script",
          args: {
            code: `
          const jobs = await tools.process_list({});
          if (!jobs.ok || jobs.processes.length !== 1) throw new Error("lost process");
          const job = await tools.process_wait({id:jobs.processes[0].id});
          if (!job.ok || !job.output.includes("lost-process")) throw new Error("lost job output");
          const outputs = await tools.output_list({});
          if (!outputs.ok || outputs.outputs.length !== 2) throw new Error("lost or duplicated captures");
          const failed = outputs.outputs.find(output=>output.sourceTool === "bash");
          const evidence = await tools.read_output({reference:failed.reference});
          if (!evidence.ok || evidence.source.execution.state !== "failed" || evidence.source.execution.exitCode !== 9 || !evidence.content[0].text.includes("nested-failure")) throw new Error("lost failure evidence");
          text("recovered immutable evidence without rerunning");
        `,
          },
        },
      ]);
      expect(
        results.find((result) => result.toolCallId === "lost-script"),
      ).toMatchObject({
        isError: true,
        content: expect.arrayContaining([
          expect.objectContaining({
            text: expect.stringContaining("enclosing script failed"),
          }),
        ]),
      });
      expect(
        results.find((result) => result.toolCallId === "recover-script"),
      ).toMatchObject({
        isError: false,
        content: expect.arrayContaining([
          expect.objectContaining({
            text: expect.stringContaining("recovered immutable evidence"),
          }),
        ]),
      });
      expect(host.errors).toEqual([]);
    } finally {
      await host.dispose();
    }
  });

  it("uses native MCP discovery and denies hidden or SDK-forbidden tools after dynamic registration", async () => {
    const server = await fakeMcpServer();
    const fixture = await loadBundle({
      nativeFactories: true,
      mcp: {
        fixture: {
          url: server.url,
          exposure: "deferred",
          toolExposure: { forbidden: "hidden" },
        },
      },
    });
    const host = await nativeSession(
      fixture,
      ["+codemode", "+tool_search"],
      [
        "read",
        "bash",
        "codemode",
        "tool_search",
        "lsp_status",
        "mcp__fixture__echo",
        "mcp__fixture__forbidden",
      ],
    );
    try {
      const results = await host.prompt([
        {
          name: "tool_search",
          args: { query: "+mcp__fixture__echo" },
          id: "mcp-search",
        },
        { name: "mcp__fixture__echo", args: {}, id: "mcp-direct" },
        {
          name: "codemode",
          args: {
            code: "text(await tools.mcp__fixture__echo({})); text(ALL_TOOLS.map(t=>t.name));",
          },
          id: "mcp-nested",
        },
        {
          name: "codemode",
          args: { code: "await tools.mcp__fixture__forbidden({});" },
          id: "hidden",
        },
        {
          name: "codemode",
          args: { code: "await tools.papercut_record({});" },
          id: "excluded",
        },
      ]);
      expect(
        results.find((result) => result.toolCallId === "mcp-direct"),
      ).toMatchObject({
        isError: false,
        content: [{ type: "text", text: "native MCP fixture called" }],
      });
      expect(
        results.find((result) => result.toolCallId === "mcp-nested"),
      ).toMatchObject({ isError: false });
      for (const id of ["hidden", "excluded"]) {
        expect(
          results.find((result) => result.toolCallId === id),
        ).toMatchObject({ isError: true });
      }
      expect(server.calls).toEqual(["echo", "echo"]);
      expect(host.errors).toEqual([]);
    } finally {
      await host.dispose();
      await server.close();
    }
  });

  it("warns once without discovery, keeping JSON stdout parseable and configuration unchanged", async () => {
    const fixture = await loadBundle({ nativeFactories: true });
    const projectPath = join(fixture.cwd, ".pi/pipkin/config.json");
    mkdirSync(dirname(projectPath), { recursive: true });
    const configs = new Map([
      [
        join(fixture.agentDir, "pipkin/config.json"),
        '{"nickname":"Pipkin","mcp":{}}',
      ],
      [projectPath, '{"sandbox":{"writable":["./generated"]}}'],
      [join(fixture.agentDir, "mcp.json"), '{"mcpServers":{}}'],
      [join(fixture.agentDir, "mcp-auth.json"), "{}"],
      [join(fixture.agentDir, "settings.json"), "{}"],
    ]);
    for (const [path, content] of configs) {
      writeFileSync(path, content);
    }

    const host = await nativeSession(
      fixture,
      ["read", "bash"],
      undefined,
      false,
    );
    let stdout = "";
    let stderr = "";
    const out = vi
      .spyOn(process.stdout, "write")
      .mockImplementation((chunk, encodingOrCallback, callback) => {
        stdout += String(chunk);
        const done =
          typeof encodingOrCallback === "function"
            ? encodingOrCallback
            : callback;
        done?.();
        return true;
      });
    const err = vi
      .spyOn(process.stderr, "write")
      .mockImplementation((chunk) => {
        stderr += String(chunk);
        return true;
      });
    try {
      expect(await host.runJson()).toBe(0);
      const events = stdout
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(events[0].type).toBe("session");
      expect(events).toContainEqual(
        expect.objectContaining({ type: "agent_settled" }),
      );
      expect(
        stderr
          .split("\n")
          .filter((line) => line.includes("Pipkin's deferred tools")),
      ).toHaveLength(1);
      expect(host.errors).toEqual([]);
      for (const [path, content] of configs) {
        expect(readFileSync(path, "utf8"), path).toBe(content);
      }
    } finally {
      out.mockRestore();
      err.mockRestore();
    }
  });

  it("does not warn when native MCP enables discovery during startup", async () => {
    const server = await fakeMcpServer();
    const fixture = await loadBundle({
      nativeFactories: true,
      mcp: { fixture: { url: server.url, exposure: "deferred" } },
    });
    const host = await nativeSession(fixture, ["read", "bash"]);
    try {
      await host.prompt([]);
      expect(host.session.getActiveToolNames()).toContain("tool_search");
      expect(
        host.notices.filter((notice) =>
          notice.includes("Pipkin's deferred tools"),
        ),
      ).toEqual([]);
    } finally {
      await host.dispose();
      await server.close();
    }
  });

  it("forwards native screenshot images and inspectable Browser errors through codemode", async () => {
    const fixture = await loadBundle({ nativeFactories: true });
    const screenshot = fixture.result.extensions
      .flatMap((extension) => [...extension.tools.values()])
      .find(
        ({ definition }) => definition.name === "headless_browser_screenshot",
      )!.definition;
    // Deterministic transport fixture: Browser owner/schema behavior is covered beside its owner.
    const image = {
      type: "image" as const,
      mimeType: "image/png" as const,
      data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a1foAAAAASUVORK5CYII=",
    };
    screenshot.execute = async () =>
      success(
        {
          ok: true,
          page: {
            tabId: "tab-1",
            url: "about:blank",
            title: "",
            generation: 0,
          },
          generation: 0,
          stateLost: false,
          image,
          width: 1,
          height: 1,
          bytes: Buffer.from(image.data, "base64").length,
        },
        { mode: "screenshot" },
      );
    const host = await nativeSession(fixture);
    try {
      const results = await host.prompt([
        {
          name: "codemode",
          args: {
            code: "const result = await tools.headless_browser_screenshot({}); image(result.image);",
          },
          id: "shot",
        },
        {
          name: "codemode",
          args: {
            code: 'const result = await tools.headless_browser_navigate({url:"file:///tmp/blocked"}); text({ok:result.ok,code:result.error.code});',
          },
          id: "browser-error",
        },
      ]);
      expect(
        results.find((result) => result.toolCallId === "shot"),
      ).toMatchObject({
        isError: false,
        content: expect.arrayContaining([image]),
        nestedCalls: {
          calls: [
            expect.objectContaining({
              name: "headless_browser_screenshot",
              status: "ok",
            }),
          ],
        },
      });
      const failure = results.find(
        (result) => result.toolCallId === "browser-error",
      )!;
      expect(failure.isError).toBe(false);
      expect(JSON.stringify(failure.content)).toContain("target");
      expect(failure.nestedCalls?.calls).toEqual([
        expect.objectContaining({
          name: "headless_browser_navigate",
          status: "error",
        }),
      ]);
      expect(host.errors).toEqual([]);
    } finally {
      await host.dispose();
    }
  });

  it("loads and captures Codex without package-local Pi dependencies or fetching", async () => {
    const directory = mkdtempSync(join(tmpdir(), "pipkin-capture-loader-"));
    const packageRoot = join(directory, "pipkin");
    const extensionPath = join(directory, "capture.ts");
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("Unexpected network request"));
    try {
      cpSync(join(ROOT, "src"), join(packageRoot, "src"), { recursive: true });
      cpSync(join(ROOT, "package.json"), join(packageRoot, "package.json"));
      for (const dependency of Object.keys(manifest.dependencies)) {
        const target = join(packageRoot, "node_modules", dependency);
        mkdirSync(dirname(target), { recursive: true });
        symlinkSync(join(ROOT, "node_modules", dependency), target, "dir");
      }
      // Managed installs omit host peers; the development tree masks this boundary.
      expect(
        existsSync(join(packageRoot, "node_modules/@earendil-works/pi-ai")),
      ).toBe(false);
      writeFileSync(
        extensionPath,
        `
        import { Type } from "typebox";
        import { createCodexOAuthAdapter } from ${JSON.stringify(join(packageRoot, "src/extensions/context/codex-oauth-adapter.ts"))};
        export default async function (pi) {
          const payload = await createCodexOAuthAdapter().capture({
            model: {
              id: "gpt-5-codex", name: "Codex", provider: "openai-codex", api: "openai-codex-responses",
              baseUrl: "https://chatgpt.com/backend-api", reasoning: true, input: ["text"],
              cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0}, contextWindow: 100000, maxTokens: 1000,
            },
            auth: {ok: true, apiKey: "header." + Buffer.from(JSON.stringify({
              "https://api.openai.com/auth": {chatgpt_account_id: "fixture"}
            })).toString("base64url") + ".signature"},
            context: {systemPrompt: "capture only", messages: [{role: "user", content: "synthetic", timestamp: 1}]},
          });
          pi.registerTool({name: "capture_fixture", label: "capture", description: "Fixture", parameters: Type.Object({}),
            execute: async () => ({content: [{type: "text", text: JSON.stringify(payload)}], details: undefined}),
          });
        }
      `,
      );
      const fixture = await loadBundle({
        packageRoot,
        additionalPaths: [extensionPath],
      });
      expect(fixture.result.errors).toEqual([]);
      const capture = fixture.result.extensions
        .flatMap((extension) => [...extension.tools.values()])
        .find((tool) => tool.definition.name === "capture_fixture")!;
      const result = await capture.definition.execute(
        "fixture",
        {},
        undefined,
        undefined,
        {} as never,
      );
      expect(result.content).toEqual([
        { type: "text", text: expect.stringContaining("synthetic") },
      ]);
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      fetch.mockRestore();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("resolves internal modules without mutating Pipkin runtime state", async () => {
    vi.resetModules();
    const before = snapshotGlobalSymbols();
    const [
      { getConfigPath },
      { formatCompactTokens },
      { setPipkinStatus },
      { createActivityPublisher },
      { startSandboxManagedExecution },
      { reserveOutput, outputScope },
    ] = await Promise.all([
      import("#lib/config"),
      import("#lib/ui/metrics"),
      import("#ui/status"),
      import("#ui/activity"),
      import("#sandbox/bash"),
      import("#context/retained-output"),
    ]);
    expect(getConfigPath("/tmp/agent")).toBe("/tmp/agent/pipkin/config.json");
    expect(formatCompactTokens(1500)).toBe("1.5k");
    for (const fn of [
      setPipkinStatus,
      createActivityPublisher,
      startSandboxManagedExecution,
      reserveOutput,
      outputScope,
    ]) {
      expect(fn).toBeTypeOf("function");
    }

    expect(snapshotGlobalSymbols()).toEqual(before);
  });
});
