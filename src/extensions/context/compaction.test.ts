import {
  SessionManager,
  buildSessionProjection,
  convertToLlm,
  type ExtensionContext,
  type SessionBeforeCompactEvent,
} from "@earendil-works/pi-coding-agent";
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type Model,
} from "@earendil-works/pi-ai";
import { describe, expect, it, vi } from "vitest";
import { createCompactionCoordinator } from "./compaction.ts";
import {
  CodexAdapterError,
  createNativeCheckpoint,
  createCodexOAuthAdapter,
  createCodexIdentity,
} from "./codex-oauth-adapter.ts";

const model = {
  id: "low-model",
  name: "Low",
  provider: "test",
  api: "openai-completions",
  baseUrl: "https://example.test",
  reasoning: true,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 100_000,
  maxTokens: 8_000,
} as Model<"openai-completions">;

const usage = {
  input: 1,
  output: 1,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 2,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function event(
  overrides: Partial<SessionBeforeCompactEvent> = {},
): SessionBeforeCompactEvent {
  return {
    type: "session_before_compact",
    preparation: {
      firstKeptEntryId: "kept",
      messagesToSummarize: [
        { role: "user", content: "old work", timestamp: 1 },
      ],
      turnPrefixMessages: [],
      isSplitTurn: false,
      tokensBefore: 123,
      fileOps: { read: new Set(), written: new Set(), edited: new Set() },
      settings: {
        enabled: true,
        reserveTokens: 8_000,
        keepRecentTokens: 1_000,
      },
    },
    branchEntries: [],
    reason: "manual",
    willRetry: false,
    signal: new AbortController().signal,
    ...overrides,
  };
}

function context(response = vi.fn(async () => assistant("summary"))) {
  const notify = vi.fn();
  const streamSimple = vi.fn(() => assistantStream(() => response()));
  return {
    response,
    streamSimple,
    notify,
    ctx: {
      model,
      thinkingLevel: "high",
      modelRegistry: {
        find: vi.fn(() => model),
        streamSimple,
      },
      ui: { notify },
      sessionManager: { getBranch: () => [], getSessionId: () => "session" },
      getSystemPrompt: () => "system",
    } as unknown as ExtensionContext,
  };
}

function assistantStream(response: () => Promise<AssistantMessage>) {
  const stream = createAssistantMessageEventStream();
  void response().then(
    (message) => stream.end(message),
    (error: unknown) =>
      stream.end({
        ...assistant(""),
        stopReason: "error",
        errorMessage: error instanceof Error ? error.message : String(error),
      }),
  );
  return stream;
}

function assistant(text: string): AssistantMessage {
  return {
    role: "assistant" as const,
    content: [{ type: "text" as const, text }],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage,
    stopReason: "stop" as const,
    timestamp: 2,
  };
}

describe("CompactionCoordinator", () => {
  it("cancels already-aborted requests without routing compaction", async () => {
    const signal = AbortSignal.abort();
    const fixture = context();
    const adapter = { ...createCodexOAuthAdapter(), supports: vi.fn() };
    await expect(
      createCompactionCoordinator({ adapter }).beforeCompact(
        event({ signal }),
        fixture.ctx,
      ),
    ).resolves.toEqual({ cancel: true });
    expect(adapter.supports).not.toHaveBeenCalled();
    expect(fixture.streamSimple).not.toHaveBeenCalled();
  });

  it("falls back after eligible native failures and reports only bounded allowlisted reasons", async () => {
    const nativeModel = {
      ...model,
      id: "gpt-5-codex",
      provider: "openai-codex",
      api: "openai-codex-responses",
      baseUrl: "https://chatgpt.com/backend-api",
    } as Model<"openai-codex-responses">;
    const unsafe = `Bearer secret-account\n${"payload".repeat(100)}`;
    const compact = vi
      .fn()
      .mockRejectedValueOnce(
        new CodexAdapterError("http", unsafe, {
          status: 503,
          requestBytes: 101,
          inputItems: 1,
        }),
      )
      .mockRejectedValueOnce(new CodexAdapterError("protocol", unsafe))
      .mockRejectedValueOnce(new Error(unsafe))
      .mockRejectedValueOnce(
        new CodexAdapterError("aborted", "request aborted"),
      );
    const response = vi.fn(async () => assistant("text fallback"));
    const streamSimple = vi.fn(() => assistantStream(() => response()));
    const reportNativeFailure = vi.fn();
    const isUsingOAuth = vi.fn(() => false);
    const notify = vi.fn();
    const ctx = {
      model: nativeModel,
      thinkingLevel: "high",
      modelRegistry: {
        getApiKeyAndHeaders: vi.fn(async () => ({
          ok: true,
          apiKey: "token",
        })),
        isUsingOAuth,
        find: vi.fn(() => model),
        streamSimple,
      },
      ui: { notify },
      sessionManager: {
        getBranch: () => [],
        buildSessionProjection: () => buildSessionProjection([kept]),
        getLeafId: () => null,
        getSessionId: () => "session",
      },
      getSystemPrompt: () => "system",
    } as unknown as ExtensionContext;
    const coordinator = createCompactionCoordinator({
      reportNativeFailure,
      adapter: {
        supports: (_model: unknown, _auth: unknown, oauth: boolean) =>
          oauth
            ? {
                provider: "openai-codex",
                api: "openai-codex-responses",
                model: nativeModel.id,
                endpoint: "https://chatgpt.com/backend-api/codex/responses",
                authMode: "oauth",
                accountFingerprint: "a".repeat(64),
                protocol: "pipkin-codex-compaction-trigger-v1",
              }
            : undefined,
        capture: vi.fn(async () => ({ input: [] })),
        compact,
      } as never,
    });
    const kept = {
      type: "message" as const,
      id: "kept",
      parentId: null,
      timestamp: new Date(1).toISOString(),
      message: { role: "user" as const, content: "kept", timestamp: 1 },
    };
    const nativeEvent = event({ branchEntries: [kept] });

    await expect(
      coordinator.beforeCompact(nativeEvent, ctx),
    ).resolves.toBeUndefined();
    expect(reportNativeFailure).not.toHaveBeenCalled();
    isUsingOAuth.mockReturnValue(true);
    for (let attempt = 0; attempt < 3; attempt++) {
      await expect(
        coordinator.beforeCompact(nativeEvent, ctx),
      ).resolves.toBeUndefined();
    }
    await expect(coordinator.beforeCompact(nativeEvent, ctx)).resolves.toEqual({
      cancel: true,
    });

    const common = {
      outcome: "pi",
      trigger: "manual",
      estimatedTokens: 123,
      model: nativeModel.id,
      contextWindow: nativeModel.contextWindow,
    };
    expect(reportNativeFailure.mock.calls).toEqual([
      [
        {
          ...common,
          reason: "request failed (503)",
          status: 503,
          requestBytes: 101,
          inputItems: 1,
        },
      ],
      [{ ...common, reason: "provider response was invalid" }],
      [{ ...common, reason: "internal adapter failure" }],
    ]);
    expect(JSON.stringify(reportNativeFailure.mock.calls)).not.toContain(
      "secret-account",
    );

    compact.mockRejectedValueOnce(
      new CodexAdapterError("transport", "Codex transport failed"),
    );
    reportNativeFailure.mockImplementationOnce(() => {
      throw new Error("session persistence failed");
    });
    await expect(
      coordinator.beforeCompact(nativeEvent, ctx),
    ).resolves.toBeUndefined();
    expect(notify).toHaveBeenCalledWith(
      expect.stringContaining("transport failed"),
      "warning",
    );

    compact.mockRejectedValueOnce(
      new CodexAdapterError("capture", "payload capture failed"),
    );
    await expect(
      coordinator.beforeCompact(nativeEvent, ctx),
    ).resolves.toBeUndefined();
    expect(reportNativeFailure).toHaveBeenLastCalledWith({
      ...common,
      reason: "provider payload capture failed",
    });
    expect(streamSimple).not.toHaveBeenCalled();
  });

  it("reports a classified Codex rejection with the actual request size, not provider text", async () => {
    const nativeModel = {
      ...model,
      id: "gpt-6.3-astra",
      provider: "openai-codex",
      api: "openai-codex-responses",
      baseUrl: "https://chatgpt.com/backend-api",
    } as Model<"openai-codex-responses">;
    const apiKey = `header.${Buffer.from(
      JSON.stringify({
        "https://api.openai.com/auth": {
          chatgpt_account_id: "private-account",
        },
      }),
    ).toString("base64url")}.signature`;
    const manager = SessionManager.inMemory("/work");
    manager.appendMessage({
      role: "user",
      content: "private work 🔒",
      timestamp: 1,
    });
    const ctx = {
      ...context().ctx,
      model: nativeModel,
      sessionManager: manager,
      modelRegistry: {
        getApiKeyAndHeaders: async () => ({ ok: true, apiKey }),
        isUsingOAuth: () => true,
      },
    } as unknown as ExtensionContext;
    const fetch = vi.fn(async (_url: URL | RequestInfo, _init?: RequestInit) =>
      Response.json(
        {
          error: {
            type: "invalid_request_error",
            code: "context_length_exceeded",
            message: "private work",
            param: apiKey,
          },
        },
        { status: 400 },
      ),
    );
    const reportNativeFailure = vi.fn();
    const coordinator = createCompactionCoordinator({
      adapter: createCodexOAuthAdapter({ fetch }),
      reportNativeFailure,
    });
    await expect(
      coordinator.beforeCompact(event({ reason: "threshold" }), ctx),
    ).resolves.toBeUndefined();
    expect(fetch).toHaveBeenCalledOnce();
    const body = fetch.mock.calls[0][1]?.body as string;
    expect(reportNativeFailure.mock.calls).toEqual([
      [
        {
          reason: "context length exceeded (400)",
          outcome: "pi",
          trigger: "threshold",
          model: nativeModel.id,
          estimatedTokens: 123,
          contextWindow: nativeModel.contextWindow,
          status: 400,
          providerCode: "context_length_exceeded",
          requestBytes: Buffer.byteLength(body),
          inputItems: JSON.parse(body).input.length,
        },
      ],
    ]);
  });

  it("uses Pi's current prompt while converting prior compaction summaries", async () => {
    const nativeModel = {
      ...model,
      id: "gpt-5-codex",
      provider: "openai-codex",
      api: "openai-codex-responses",
      baseUrl: "https://chatgpt.com/backend-api",
    } as Model<"openai-codex-responses">;
    const capture = vi.fn(
      async ({ context }: { context: { messages: unknown[] } }) => ({
        input: context.messages,
      }),
    );
    const adapter = {
      supports: vi.fn(() => ({ identity: "native" })),
      capture,
      compact: vi.fn(async () => ({
        summary: "native marker",
        details: {},
        usage,
      })),
    };
    const entries = [
      {
        type: "message" as const,
        id: "old",
        parentId: null,
        timestamp: new Date(1).toISOString(),
        message: { role: "user" as const, content: "old", timestamp: 1 },
      },
      {
        type: "message" as const,
        id: "kept",
        parentId: "old",
        timestamp: new Date(2).toISOString(),
        message: { role: "user" as const, content: "kept", timestamp: 2 },
      },
      {
        type: "compaction" as const,
        id: "textual",
        parentId: "kept",
        timestamp: new Date(3).toISOString(),
        summary: "prior textual summary",
        firstKeptEntryId: "kept",
        tokensBefore: 10,
        systemMessage: {
          role: "system" as const,
          content: "persisted prompt",
          toolsAdded: [
            {
              name: "persisted_tool",
              description: "persisted tool",
              parameters: { type: "object" },
            },
          ],
          timestamp: 3,
        },
      },
    ];
    const notify = vi.fn();
    const ctx = {
      model: nativeModel,
      thinkingLevel: "high",
      modelRegistry: {
        getApiKeyAndHeaders: vi.fn(async () => ({
          ok: true,
          apiKey: "token",
        })),
        isUsingOAuth: vi.fn(() => true),
      },
      ui: { notify },
      sessionManager: {
        getBranch: () => entries,
        buildSessionProjection: () => buildSessionProjection(entries),
        getLeafId: () => "textual",
        getSessionId: () => "session",
      },
      getSystemPrompt: () => "system",
    } as unknown as ExtensionContext;
    const coordinator = createCompactionCoordinator({
      adapter: adapter as never,
    });

    await expect(
      coordinator.beforeCompact(
        event({
          branchEntries: entries,
          preparation: { ...event().preparation, firstKeptEntryId: "kept" },
        }),
        ctx,
      ),
    ).resolves.toEqual(
      expect.objectContaining({ compaction: expect.anything() }),
    );

    const current = capture.mock.calls[0]?.[0].context as {
      systemPrompt?: string;
      tools?: unknown[];
      messages: Array<{ role: string; content: unknown }>;
    };
    expect(current.systemPrompt).toBe("system");
    expect(current.tools).toEqual([
      expect.objectContaining({ name: "persisted_tool" }),
    ]);
    expect(current.messages.some((message) => message.role === "system")).toBe(
      false,
    );

    const captured = capture.mock.calls.flatMap(
      ([input]) =>
        input.context.messages as Array<{ role: string; content: unknown }>,
    );
    expect(captured).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: "user",
          content: [
            expect.objectContaining({
              text: expect.stringContaining("prior textual summary"),
            }),
          ],
        }),
      ]),
    );
  });

  it("replays persisted checkpoints across forks, resume, and another native compaction", async () => {
    const nativeModel = {
      ...model,
      id: "gpt-5-codex",
      provider: "openai-codex",
      api: "openai-codex-responses",
      baseUrl: "https://chatgpt.com/backend-api",
    } as Model<"openai-codex-responses">;
    const apiKey = `header.${Buffer.from(
      JSON.stringify({
        "https://api.openai.com/auth": { chatgpt_account_id: "account" },
      }),
    ).toString("base64url")}.signature`;
    const auth = { ok: true as const, apiKey };
    const fetch = vi.fn(
      async (_url: URL | RequestInfo, _init?: RequestInit) =>
        new Response(
          [
            {
              type: "response.output_item.done",
              item: {
                type: "compaction",
                id: "cmp-next",
                encrypted_content: "next opaque",
              },
            },
            { type: "response.completed", response: { status: "completed" } },
          ]
            .map((item) => `data: ${JSON.stringify(item)}\n\n`)
            .join(""),
        ),
    );
    const adapter = createCodexOAuthAdapter({ fetch });
    const checkpoint = createNativeCheckpoint({
      identity: createCodexIdentity(nativeModel, auth, true)!,
      artifact: [{ type: "compaction", encrypted_content: "opaque" }],
      lineage: { firstKeptEntryId: "kept", leafId: "projected" },
      usage,
    });
    if (!checkpoint) {
      throw new Error("expected native checkpoint fixture");
    }
    const entries = [
      {
        type: "message" as const,
        id: "kept",
        parentId: null,
        timestamp: new Date(1).toISOString(),
        message: { role: "user" as const, content: "kept", timestamp: 1 },
      },
      {
        type: "message" as const,
        id: "overflow",
        parentId: "kept",
        timestamp: new Date(1).toISOString(),
        message: {
          role: "user" as const,
          content: "abandoned overflow input",
          timestamp: 1,
        },
      },
      {
        type: "context_edit" as const,
        id: "overflow-omission",
        parentId: "overflow",
        timestamp: new Date(1).toISOString(),
        targetId: "overflow",
        replacement: null,
      },
      {
        type: "context_edit" as const,
        id: "projected",
        parentId: "overflow-omission",
        timestamp: new Date(1).toISOString(),
        targetId: "kept",
        replacement: { content: "canonical kept text" },
      },
      {
        type: "compaction" as const,
        id: "native",
        parentId: "projected",
        timestamp: new Date(2).toISOString(),
        summary: checkpoint.summary,
        details: checkpoint.details,
        firstKeptEntryId: "kept",
        tokensBefore: 1,
      },
      {
        type: "message" as const,
        id: "later",
        parentId: "native",
        timestamp: new Date(3).toISOString(),
        message: { role: "user" as const, content: "later", timestamp: 3 },
      },
    ];
    const coordinator = createCompactionCoordinator({
      adapter,
    });
    const restoredEntries = () => JSON.parse(JSON.stringify(entries)) as never;
    const resumed = SessionManager.inMemory(
      "/resumed",
      undefined,
      restoredEntries(),
    );
    const containingFork = SessionManager.inMemory(
      "/fork-containing-checkpoint",
      undefined,
      restoredEntries(),
    );
    containingFork.branch("native");
    const forkBeforeCheckpoint = SessionManager.inMemory(
      "/fork-before-checkpoint",
      undefined,
      restoredEntries(),
    );
    forkBeforeCheckpoint.branch("kept");
    const contextFor = (sessionManager: SessionManager) =>
      ({
        model: nativeModel,
        modelRegistry: {
          getApiKeyAndHeaders: vi.fn(async () => auth),
          isUsingOAuth: vi.fn(() => true),
        },
        abort: vi.fn(),
        ui: { notify: vi.fn() },
        sessionManager,
        getSystemPrompt: () => "current forced prompt ".repeat(2_000),
      }) as unknown as ExtensionContext;
    const payloadFor = (sessionManager: SessionManager) =>
      adapter.capture({
        model: nativeModel,
        auth,
        context: {
          systemPrompt: contextFor(sessionManager).getSystemPrompt(),
          messages: convertToLlm(
            sessionManager.buildSessionProjection().messages,
          ).filter((message) => message.role !== "system"),
        },
      });
    const payload = await payloadFor(resumed);
    const [prompt] = payload.input as unknown[];
    expect(prompt).toEqual({
      role: "developer",
      content: contextFor(resumed).getSystemPrompt(),
    });
    const replayed = (await coordinator.beforeProviderRequest(
      payload,
      contextFor(resumed),
    )) as typeof payload;
    expect(replayed.input).toEqual([
      prompt,
      ...checkpoint.details.checkpoint.artifact,
      { role: "user", content: [{ type: "input_text", text: "later" }] },
    ]);
    const forkPayload = await payloadFor(containingFork);
    const forkReplayed = (await coordinator.beforeProviderRequest(
      forkPayload,
      contextFor(containingFork),
    )) as typeof payload;
    expect(forkReplayed.input).toEqual([
      prompt,
      ...checkpoint.details.checkpoint.artifact,
    ]);
    await expect(
      coordinator.beforeProviderRequest(
        await payloadFor(forkBeforeCheckpoint),
        contextFor(forkBeforeCheckpoint),
      ),
    ).resolves.toBeUndefined();

    const invalidated = SessionManager.inMemory(
      "/invalidated",
      undefined,
      restoredEntries(),
    );
    invalidated.appendContextEdit("kept", {
      content: "changed after checkpoint",
    });
    const invalidatedContext = contextFor(invalidated);
    await expect(
      coordinator.beforeProviderRequest(
        await payloadFor(invalidated),
        invalidatedContext,
      ),
    ).resolves.toBeUndefined();
    expect(invalidatedContext.abort).toHaveBeenCalledOnce();
    expect(invalidatedContext.ui.notify).toHaveBeenCalledWith(
      expect.stringContaining(
        "checkpoint input segment changed or is ambiguous",
      ),
      "warning",
    );
    await coordinator.beforeProviderRequest(
      await payloadFor(invalidated),
      invalidatedContext,
    );
    expect(invalidatedContext.abort).toHaveBeenCalledTimes(2);
    expect(invalidatedContext.ui.notify).toHaveBeenCalledOnce();
    expect(invalidatedContext.ui.notify).toHaveBeenCalledWith(
      expect.stringContaining("Retrying unchanged will abort again"),
      "warning",
    );

    const compacted = await coordinator.beforeCompact(
      event({
        branchEntries: resumed.getBranch(),
        preparation: { ...event().preparation, firstKeptEntryId: "later" },
      }),
      contextFor(resumed),
    );
    expect(compacted).toHaveProperty("compaction");
    if (!compacted || !("compaction" in compacted)) {
      throw new Error("expected native compaction");
    }
    const sent = JSON.parse(fetch.mock.calls[0]?.[1]?.body as string);
    expect(sent.input).toEqual([
      prompt,
      ...checkpoint.details.checkpoint.artifact,
      { role: "user", content: [{ type: "input_text", text: "later" }] },
      { type: "compaction_trigger" },
    ]);
    const next = compacted.compaction;
    resumed.appendCompaction(
      next.summary,
      next.firstKeptEntryId,
      next.tokensBefore,
      next.details,
    );
    const nextReplayed = (await coordinator.beforeProviderRequest(
      await payloadFor(resumed),
      contextFor(resumed),
    )) as typeof payload;
    expect(nextReplayed.input).toEqual([
      prompt,
      { role: "user", content: [{ type: "input_text", text: "later" }] },
      { type: "compaction", id: "cmp-next", encrypted_content: "next opaque" },
    ]);
  });

  it("falls back for an unsupported runtime prompt only before native authority exists", async () => {
    const textual = context();
    const manager = SessionManager.inMemory("/work");
    manager.appendMessage({
      role: "system",
      content: "canonical prompt",
      timestamp: 1,
    });
    const kept = manager.appendMessage({
      role: "user",
      content: "kept",
      timestamp: 2,
    });
    const identity = {
      provider: "openai-codex",
      api: "openai-codex-responses",
      model: model.id,
      endpoint: "https://chatgpt.com/backend-api/codex/responses",
      authMode: "oauth",
      accountFingerprint: "a".repeat(64),
      protocol: "pipkin-codex-compaction-trigger-v1",
    } as const;
    const adapter = {
      ...createCodexOAuthAdapter(),
      supports: () => identity,
      capture: vi.fn(),
      compact: vi.fn(),
    };
    const abort = vi.fn();
    const ctx = {
      ...textual.ctx,
      model: {
        ...model,
        provider: "openai-codex",
        api: "openai-codex-responses",
        compat: { supportsMidConvoSystemMessages: true },
      },
      sessionManager: manager,
      abort,
      getSystemPrompt: () => "forced prompt",
      modelRegistry: {
        ...textual.ctx.modelRegistry,
        getApiKeyAndHeaders: async () => ({ ok: true, apiKey: "token" }),
        isUsingOAuth: () => true,
      },
    } as unknown as ExtensionContext;
    const coordinator = createCompactionCoordinator({
      adapter,
    });
    await expect(
      coordinator.beforeCompact(
        event({
          branchEntries: manager.getBranch(),
          preparation: { ...event().preparation, firstKeptEntryId: kept },
        }),
        ctx,
      ),
    ).resolves.toBeUndefined();
    expect(textual.streamSimple).not.toHaveBeenCalled();
    expect(adapter.capture).not.toHaveBeenCalled();
    expect(adapter.compact).not.toHaveBeenCalled();
    const checkpoint = createNativeCheckpoint({
      identity,
      artifact: [{ type: "compaction", encrypted_content: "opaque" }],
      lineage: { firstKeptEntryId: kept, leafId: manager.getLeafId() },
      usage,
    });
    manager.appendCompaction(checkpoint.summary, kept, 100, checkpoint.details);
    await expect(
      coordinator.beforeCompact(
        event({ branchEntries: manager.getBranch() }),
        ctx,
      ),
    ).resolves.toEqual({ cancel: true });
    await expect(
      coordinator.beforeProviderRequest({ input: [] }, ctx),
    ).resolves.toBeUndefined();
    expect(abort).toHaveBeenCalledOnce();
    expect(textual.streamSimple).not.toHaveBeenCalled();
    expect(textual.notify).toHaveBeenCalledWith(
      expect.stringContaining("runtime system projection is unsupported"),
      "warning",
    );
  });

  it("refuses instructed, incompatible and corrupt opaque authority without any textual fallback", async () => {
    const nativeModel = {
      ...model,
      id: "gpt-5-codex",
      provider: "openai-codex",
      api: "openai-codex-responses",
      baseUrl: "https://chatgpt.com/backend-api",
    } as Model<"openai-codex-responses">;
    const apiKey = `header.${Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "original-account" } })).toString("base64url")}.signature`;
    const auth = { ok: true as const, apiKey };
    const manager = SessionManager.inMemory("/work");
    const kept = manager.appendMessage({
      role: "user",
      content: "kept",
      timestamp: 1,
    });
    const checkpoint = createNativeCheckpoint({
      identity: createCodexIdentity(nativeModel, auth, true)!,
      artifact: [{ type: "compaction", encrypted_content: "opaque fixture" }],
      lineage: { firstKeptEntryId: kept, leafId: kept },
      usage,
    });
    const checkpointId = manager.appendCompaction(
      checkpoint.summary,
      kept,
      100,
      checkpoint.details,
    );
    const fetch = vi.fn();
    const adapter = createCodexOAuthAdapter({ fetch });
    const textual = context();
    const abort = vi.fn();
    const ctx = {
      ...textual.ctx,
      model: nativeModel,
      abort,
      sessionManager: manager,
      modelRegistry: {
        ...textual.ctx.modelRegistry,
        getApiKeyAndHeaders: vi.fn(async () => auth),
        isUsingOAuth: () => true,
      },
    } as unknown as ExtensionContext;
    const reportNativeFailure = vi.fn();
    const coordinator = createCompactionCoordinator({
      adapter,
      reportNativeFailure,
    });
    const attempt = (customInstructions?: string) =>
      coordinator.beforeCompact(
        event({
          branchEntries: manager.getBranch(),
          customInstructions,
          preparation: { ...event().preparation, firstKeptEntryId: kept },
        }),
        ctx,
      );
    expect(await attempt("summarize differently")).toEqual({ cancel: true });
    ctx.model = model;
    await coordinator.modelSelect({ model } as never, ctx);
    expect(textual.notify).toHaveBeenCalledWith(
      expect.stringContaining("original compatible Codex model/account"),
      "warning",
    );
    expect(await attempt()).toEqual({ cancel: true });
    expect(
      await coordinator.beforeProviderRequest({ input: [] }, ctx),
    ).toBeUndefined();
    expect(abort).toHaveBeenCalledOnce();
    ctx.model = nativeModel;
    manager.appendCompaction(checkpoint.summary, kept, 100, {
      ...checkpoint.details,
      kind: "corrupt-kind",
    });
    expect(await attempt()).toEqual({ cancel: true });
    manager.branch(checkpointId);
    manager.appendCompaction("unrelated textual summary", kept, 100);
    expect(await attempt()).toEqual({ cancel: true });
    expect(textual.streamSimple).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(reportNativeFailure).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: "compatible Codex OAuth route is unavailable",
        outcome: "cancelled",
      }),
    );
  });

  it("does not replay a checkpoint whose persisted lineage differs from its entry", async () => {
    const nativeModel = {
      ...model,
      id: "gpt-5-codex",
      provider: "openai-codex",
      api: "openai-codex-responses",
      baseUrl: "https://chatgpt.com/backend-api",
    } as Model<"openai-codex-responses">;
    const checkpoint = createNativeCheckpoint({
      identity: {
        provider: "openai-codex",
        api: "openai-codex-responses",
        model: nativeModel.id,
        endpoint: "https://chatgpt.com/backend-api/codex/responses",
        authMode: "oauth",
        accountFingerprint: "a".repeat(64),
        protocol: "pipkin-codex-compaction-trigger-v1",
      },
      artifact: [{ type: "compaction", encrypted_content: "opaque" }],
      lineage: { firstKeptEntryId: "tampered", leafId: "kept" },
      usage,
    });
    if (!checkpoint) {
      throw new Error("expected native checkpoint fixture");
    }
    const entries = [
      {
        type: "message" as const,
        id: "kept",
        parentId: null,
        timestamp: new Date(1).toISOString(),
        message: { role: "user" as const, content: "kept", timestamp: 1 },
      },
      {
        type: "compaction" as const,
        id: "native",
        parentId: "kept",
        timestamp: new Date(2).toISOString(),
        summary: checkpoint.summary,
        details: checkpoint.details,
        firstKeptEntryId: "kept",
        tokensBefore: 1,
      },
    ];
    const replay = vi.fn();
    const notify = vi.fn();
    const coordinator = createCompactionCoordinator({
      adapter: {
        ...createCodexOAuthAdapter(),
        supports: () => checkpoint.details.identity,
        replay,
      },
    });
    const abort = vi.fn();
    const ctx = {
      abort,
      model: nativeModel,
      modelRegistry: {
        getApiKeyAndHeaders: vi.fn(async () => ({ ok: true, apiKey: "token" })),
        isUsingOAuth: vi.fn(() => true),
      },
      ui: { notify },
      sessionManager: { getBranch: () => entries },
    } as unknown as ExtensionContext;

    await expect(
      coordinator.beforeProviderRequest({ input: [] }, ctx),
    ).resolves.toBeUndefined();
    expect(replay).not.toHaveBeenCalled();
    expect(abort).toHaveBeenCalledOnce();
    expect(notify).toHaveBeenCalledWith(
      expect.stringContaining("checkpoint lineage changed"),
      "warning",
    );
  });
});
