import { createHash } from "node:crypto";
import { arch, platform, release } from "node:os";
import { isDeepStrictEqual } from "node:util";
import { calculateCost, normalizeContext } from "@earendil-works/pi-ai";
import { openAICodexResponsesApi } from "@earendil-works/pi-ai/compat";
import { createParser } from "eventsource-parser";
import type {
  AssistantMessageEventStream,
  Context,
  Model,
  SimpleStreamOptions,
  TranscriptContext,
  Usage,
} from "@earendil-works/pi-ai";

type ResolvedRequestAuth =
  | {
      ok: true;
      apiKey?: string;
      headers?: Record<string, string | null>;
      baseUrl?: string;
    }
  | { ok: false; error: string };

const ENDPOINT = "https://chatgpt.com/backend-api/codex/responses";
const PROTOCOL = "pipkin-codex-compaction-trigger-v1";
export const NATIVE_COMPACTION_MARKER =
  "[Context compacted by OpenAI Codex. The authoritative prior context is an opaque provider checkpoint and is not portable to another model or provider.]";
const MAX_RETRIES = 2;
const MAX_RETRY_DELAY_MS = 2_000;

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };

type CodexIdentity = {
  provider: "openai-codex";
  api: "openai-codex-responses";
  model: string;
  endpoint: string;
  authMode: "oauth";
  accountFingerprint: string;
  protocol: typeof PROTOCOL;
};

type NativeCompactionDetails = {
  kind: "pipkin-native-compaction";
  schemaVersion: 1;
  adapter: "openai-codex";
  identity: CodexIdentity;
  checkpoint: { artifact: Json[] };
  lineage: { firstKeptEntryId: string; leafId: string | null };
};

type Checkpoint = {
  summary: typeof NATIVE_COMPACTION_MARKER;
  details: NativeCompactionDetails;
  usage: Usage;
};

const providerReasons = {
  context_length_exceeded: "context length exceeded",
  invalid_encrypted_content: "invalid encrypted content",
  invalid_request_error: "invalid request",
  invalid_value: "invalid input value",
  invalid_type: "invalid input type",
  unsupported_parameter: "unsupported parameter",
  unsupported_value: "unsupported value",
  missing_required_parameter: "missing required parameter",
  unknown_parameter: "unknown parameter",
} as const;

type ProviderCode = keyof typeof providerReasons;
export type CodexHttpFailure = {
  status: number;
  providerCode?: ProviderCode;
  requestBytes: number;
  inputItems: number;
};

export function codexHttpReason({
  status,
  providerCode,
}: CodexHttpFailure): string {
  const reason = providerCode
    ? providerReasons[providerCode]
    : "request failed";
  return `${reason} (${status})`;
}

type AdapterErrorCode =
  | "aborted"
  | "auth"
  | "http"
  | "transport"
  | "capture"
  | "protocol"
  | "validation";

export class CodexAdapterError extends Error {
  constructor(
    readonly code: AdapterErrorCode,
    message: string,
    readonly http?: CodexHttpFailure,
  ) {
    super(message);
    this.name = "CodexAdapterError";
  }
}

export type CodexAdapterDependencies = {
  fetch?: typeof globalThis.fetch;
  sleep?: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
  serializer?: CodexSerializer;
};

type CodexSerializer = (
  model: Model<"openai-codex-responses">,
  context: TranscriptContext,
  options: SimpleStreamOptions,
) => AssistantMessageEventStream;

export type CaptureInput = {
  model: Model<"openai-codex-responses">;
  context: Context;
  auth: ResolvedRequestAuth & { ok: true; apiKey: string };
  thinking?: SimpleStreamOptions["reasoning"];
  sessionId?: string;
  signal?: AbortSignal;
};

export type CompactionInput = {
  identity: CodexIdentity;
  model: Model<"openai-codex-responses">;
  auth: ResolvedRequestAuth & { ok: true; apiKey: string };
  payload: JsonObject;
  lineage: NativeCompactionDetails["lineage"];
  sessionId?: string;
  signal?: AbortSignal;
};

export function normalizeCodexEndpoint(
  baseUrl: string | undefined,
): string | undefined {
  if (!baseUrl?.trim()) {
    return undefined;
  }
  let raw = baseUrl.trim().replace(/\/+$/, "");
  if (raw.endsWith("/codex/responses")) {
    // Already a Pi-AI Codex Responses endpoint.
  } else if (raw.endsWith("/codex")) {
    raw += "/responses";
  } else {
    raw += "/codex/responses";
  }

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  return url.href === ENDPOINT ? ENDPOINT : undefined;
}

export function createCodexIdentity(
  model: Model<"openai-codex-responses">,
  auth: ResolvedRequestAuth,
  isUsingOAuth: boolean,
): CodexIdentity | undefined {
  if (
    model.provider !== "openai-codex" ||
    model.api !== "openai-codex-responses" ||
    !isUsingOAuth ||
    !auth.ok ||
    !auth.apiKey
  ) {
    return undefined;
  }
  const endpoint = normalizeCodexEndpoint(auth.baseUrl ?? model.baseUrl);
  const accountId = extractAccountId(auth.apiKey);
  if (!endpoint || !accountId) {
    return undefined;
  }
  return {
    provider: "openai-codex",
    api: "openai-codex-responses",
    model: model.id,
    endpoint,
    authMode: "oauth",
    accountFingerprint: createHash("sha256")
      .update("pipkin-codex-account-v1\0")
      .update(accountId)
      .digest("hex"),
    protocol: PROTOCOL,
  };
}

export function validateNativeCompactionDetails(
  value: unknown,
): NativeCompactionDetails | undefined {
  if (
    !isObject(value) ||
    value.kind !== "pipkin-native-compaction" ||
    value.schemaVersion !== 1 ||
    value.adapter !== "openai-codex" ||
    !validIdentity(value.identity) ||
    !isObject(value.checkpoint) ||
    !Array.isArray(value.checkpoint.artifact) ||
    !isValidArtifact(value.checkpoint.artifact) ||
    !isObject(value.lineage) ||
    !nonemptyString(value.lineage.firstKeptEntryId) ||
    (value.lineage.leafId !== null && !nonemptyString(value.lineage.leafId))
  ) {
    return undefined;
  }
  return value as NativeCompactionDetails;
}

export function createNativeCheckpoint(input: {
  identity: CodexIdentity;
  artifact: Json[];
  lineage: NativeCompactionDetails["lineage"];
  usage: Usage;
}): Checkpoint {
  return {
    summary: NATIVE_COMPACTION_MARKER,
    details: {
      kind: "pipkin-native-compaction",
      schemaVersion: 1,
      adapter: "openai-codex",
      identity: input.identity,
      checkpoint: { artifact: input.artifact },
      lineage: input.lineage,
    },
    usage: input.usage,
  };
}

export function checkpointInputItems(payload: JsonObject): Json[] {
  if (!Array.isArray(payload.input)) {
    return [];
  }
  const start = payload.input.findIndex(isContinuationItem);
  const marker = payload.input[start];
  if (
    !isContinuationItem(marker) ||
    !Array.isArray(marker.content) ||
    !marker.content.some(
      (item) =>
        isObject(item) &&
        item.type === "input_text" &&
        typeof item.text === "string" &&
        item.text.includes(NATIVE_COMPACTION_MARKER),
    )
  ) {
    return [];
  }
  // The leading prompt and tool declarations belong to the live request. So
  // does the trailing reasoning configuration Pi adds to standalone captures.
  const last = payload.input.at(-1);
  const end =
    isObject(last) && last.type === "configuration_update" ? -1 : undefined;
  return payload.input.slice(start, end);
}

export function replaceCanonicalInputSegment(
  payload: JsonObject,
  expectedItems: Json[],
  details: NativeCompactionDetails,
  currentIdentity: CodexIdentity,
): JsonObject | undefined {
  if (
    !isDeepStrictEqual(details.identity, currentIdentity) ||
    !Array.isArray(payload.input) ||
    expectedItems.length === 0
  ) {
    return undefined;
  }
  let start: number | undefined;
  for (
    let index = 0;
    index <= payload.input.length - expectedItems.length;
    index++
  ) {
    if (
      expectedItems.every((item, offset) =>
        isDeepStrictEqual(item, (payload.input as Json[])[index + offset]),
      )
    ) {
      if (start !== undefined) {
        return undefined;
      }
      start = index;
    }
  }
  if (start === undefined) {
    return undefined;
  }
  return {
    ...payload,
    input: [
      ...payload.input.slice(0, start),
      ...details.checkpoint.artifact,
      ...payload.input.slice(start + expectedItems.length),
    ],
  };
}

export function createCodexOAuthAdapter(
  dependencies: CodexAdapterDependencies = {},
) {
  const fetchFn = dependencies.fetch ?? globalThis.fetch;
  // Use the host-mapped export; managed installs have no local Pi packages.
  const serializer =
    dependencies.serializer ?? openAICodexResponsesApi().streamSimple;
  const sleep = dependencies.sleep ?? wait;

  return {
    supports: createCodexIdentity,

    async capture(input: CaptureInput): Promise<JsonObject> {
      let captured: JsonObject | undefined;
      const stream = serializer(
        { ...input.model, baseUrl: input.auth.baseUrl ?? input.model.baseUrl },
        normalizeContext(input.context),
        {
          apiKey: input.auth.apiKey,
          headers: input.auth.headers,
          sessionId: input.sessionId,
          signal: input.signal,
          transport: "sse",
          reasoning: input.thinking,
          onPayload: (payload) => {
            captured = payload as JsonObject;
            throw new CaptureStop();
          },
        },
      );
      // Pi turns the deliberate stop into a terminal stream event. Consume it
      // so the serializer completes without dispatching a provider request.
      for await (const _event of stream) {
      }
      const terminal = await stream.result();
      if (!captured) {
        throw new CodexAdapterError(
          terminal.stopReason === "aborted" ? "aborted" : "capture",
          terminal.stopReason === "aborted"
            ? "payload capture aborted"
            : "payload capture failed",
        );
      }
      return captured;
    },

    async compact(input: CompactionInput): Promise<Checkpoint> {
      const result = await requestCompaction({ ...input, fetchFn, sleep });
      return createNativeCheckpoint({
        identity: input.identity,
        artifact: result.artifact,
        lineage: input.lineage,
        usage: result.usage,
      });
    },

    validate: validateNativeCompactionDetails,
    isCompatible(
      details: NativeCompactionDetails,
      identity: CodexIdentity,
    ): boolean {
      return isDeepStrictEqual(details.identity, identity);
    },
    replay: replaceCanonicalInputSegment,
  };
}

class CaptureStop extends Error {}

async function requestCompaction(
  input: CompactionInput & {
    fetchFn: typeof globalThis.fetch;
    sleep: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
  },
): Promise<{ artifact: Json[]; usage: Usage }> {
  throwIfAborted(input.signal);
  const accountId = extractAccountId(input.auth.apiKey);
  if (!accountId) {
    throw new CodexAdapterError("auth", "invalid Codex OAuth credentials");
  }
  const body = {
    ...input.payload,
    // Pi clamps ordinary output near the context limit. Codex requires at least
    // 20,000 tokens if a compaction trigger specifies an output limit.
    max_output_tokens: undefined,
    store: false,
    input: [...(input.payload.input as Json[]), { type: "compaction_trigger" }],
  };
  const serialized = JSON.stringify(body);
  const headers = new Headers(input.model.headers);
  for (const [name, value] of Object.entries(input.auth.headers ?? {})) {
    if (value === null) {
      headers.delete(name);
    } else {
      headers.set(name, value);
    }
  }
  headers.set("authorization", `Bearer ${input.auth.apiKey}`);
  headers.set("chatgpt-account-id", accountId);
  headers.set("originator", "pi");
  headers.set("user-agent", `pi (${platform()} ${release()}; ${arch()})`);
  headers.set("openai-beta", "responses=experimental");
  appendHeaderToken(headers, "x-codex-beta-features", "remote_compaction_v2");
  headers.set("accept", "text/event-stream");
  headers.set("content-type", "application/json");
  if (input.sessionId) {
    headers.set("session-id", input.sessionId);
    headers.set("x-client-request-id", input.sessionId);
  }

  for (let attempt = 0; ; attempt++) {
    let response: Response;
    try {
      response = await input.fetchFn(input.identity.endpoint, {
        method: "POST",
        headers,
        body: serialized,
        signal: input.signal,
      });
    } catch {
      throwIfAborted(input.signal);
      if (attempt < MAX_RETRIES) {
        await input.sleep(retryDelay(attempt), input.signal);
        continue;
      }
      throw new CodexAdapterError("transport", "Codex transport failed");
    }
    if (!response.ok) {
      if (isRetryableStatus(response.status) && attempt < MAX_RETRIES) {
        const delay = retryAfter(response.headers) ?? retryDelay(attempt);
        if (delay <= MAX_RETRY_DELAY_MS) {
          await response.body?.cancel();
          await input.sleep(delay, input.signal);
          continue;
        }
      }
      const providerCode = await readProviderCode(response, input.signal);
      throwIfAborted(input.signal);
      throw new CodexAdapterError(
        response.status === 401 || response.status === 403 ? "auth" : "http",
        `Codex request failed (${response.status})`,
        {
          status: response.status,
          ...(providerCode && { providerCode }),
          requestBytes: Buffer.byteLength(serialized),
          inputItems: body.input.length,
        },
      );
    }
    try {
      return await parseCompactionSse(
        response,
        input.signal,
        input.model,
        input.payload.input as Json[],
      );
    } catch (error) {
      throwIfAborted(input.signal);
      if (error instanceof CodexAdapterError) {
        throw error;
      }
      if (attempt < MAX_RETRIES) {
        await input.sleep(retryDelay(attempt), input.signal);
        continue;
      }
      throw new CodexAdapterError("transport", "Codex stream failed");
    }
  }
}

// Diagnostics must not hold up fallback on a stalled or oversized error body.
// Never pass through provider text, even in fields named "code" or "type".
async function readProviderCode(
  response: Response,
  signal?: AbortSignal,
): Promise<ProviderCode | undefined> {
  if (!response.body) {
    return undefined;
  }
  const bytes = new Uint8Array(8192);
  let size = 0;
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), 1000);
  try {
    await response.body.pipeTo(
      new WritableStream<Uint8Array>({
        write(chunk) {
          if (size + chunk.length > bytes.length) {
            throw new RangeError("error body too large");
          }
          bytes.set(chunk, size);
          size += chunk.length;
        },
      }),
      {
        signal: signal
          ? AbortSignal.any([signal, timeout.signal])
          : timeout.signal,
      },
    );
    const data: unknown = JSON.parse(
      new TextDecoder().decode(bytes.subarray(0, size)),
    );
    if (!isObject(data)) {
      return undefined;
    }
    const error = isObject(data.error) ? data.error : data;
    for (const key of [error.code, error.type]) {
      if (typeof key === "string" && Object.hasOwn(providerReasons, key)) {
        return key as ProviderCode;
      }
    }
  } catch {
    // Status and request measurements are still available.
  } finally {
    clearTimeout(timer);
  }
  return undefined;
}

function appendHeaderToken(
  headers: Headers,
  name: string,
  requiredToken: string,
): void {
  const tokens = (headers.get(name) ?? "")
    .split(",")
    .map((token) => token.trim())
    .filter(Boolean);
  if (
    !tokens.some((token) => token.toLowerCase() === requiredToken.toLowerCase())
  ) {
    tokens.push(requiredToken);
  }
  headers.set(name, tokens.join(", "));
}

async function parseCompactionSse(
  response: Response,
  signal: AbortSignal | undefined,
  model: Model<"openai-codex-responses">,
  canonicalInput: Json[],
): Promise<{ artifact: Json[]; usage: Usage }> {
  if (!response.body) {
    throw new CodexAdapterError("protocol", "missing response body");
  }
  const reader = response.body.getReader();
  const onAbort = () => {
    void reader.cancel().catch(() => {});
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  const decoder = new TextDecoder();
  let compaction: JsonObject | undefined;
  let completed: JsonObject | undefined;
  const parser = createParser({
    onEvent: ({ data }) => {
      if (completed || data === "[DONE]") {
        return;
      }
      let event: unknown;
      try {
        event = JSON.parse(data);
      } catch {
        throw new CodexAdapterError("protocol", "invalid SSE JSON");
      }
      if (!isObject(event)) {
        throw new CodexAdapterError("protocol", "invalid SSE event");
      }
      if (
        event.type === "error" ||
        event.type === "response.failed" ||
        event.type === "response.incomplete"
      ) {
        throw new CodexAdapterError("protocol", "Codex operation failed");
      }
      if (
        event.type === "response.output_item.done" &&
        isObject(event.item) &&
        event.item.type === "compaction"
      ) {
        if (compaction || !isCompactionArtifact(event.item)) {
          throw new CodexAdapterError(
            "protocol",
            "invalid compaction artifact",
          );
        }
        compaction = event.item;
      }
      if (
        event.type === "response.completed" ||
        event.type === "response.done"
      ) {
        if (
          !isObject(event.response) ||
          event.response.status !== "completed"
        ) {
          throw new CodexAdapterError(
            "protocol",
            "Codex operation did not complete",
          );
        }
        completed = event.response;
      }
    },
  });
  try {
    while (!completed) {
      throwIfAborted(signal);
      const { done, value } = await reader.read();
      throwIfAborted(signal);
      if (done) {
        break;
      }
      parser.feed(decoder.decode(value, { stream: true }));
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (!completed || !compaction) {
    throw new CodexAdapterError(
      "protocol",
      "missing completed compaction artifact",
    );
  }
  // Codex continuation retains real user turns in order before the opaque item.
  // Neither synthetic controls nor other provider output belong in the checkpoint.
  return {
    artifact: [...canonicalInput.filter(isContinuationItem), compaction],
    usage: normalizeUsage(completed.usage, model),
  };
}

function normalizeUsage(
  value: unknown,
  model: Model<"openai-codex-responses">,
): Usage {
  const usage = isObject(value) ? value : {};
  const inputDetails = isObject(usage.input_tokens_details)
    ? usage.input_tokens_details
    : {};
  const outputDetails = isObject(usage.output_tokens_details)
    ? usage.output_tokens_details
    : {};
  const cacheRead = nonNegative(inputDetails.cached_tokens) ?? 0;
  const cacheWrite = nonNegative(inputDetails.cache_write_tokens) ?? 0;
  const reportedInput = nonNegative(usage.input_tokens ?? usage.input) ?? 0;
  const input = Math.max(0, reportedInput - cacheRead - cacheWrite);
  const output = nonNegative(usage.output_tokens ?? usage.output) ?? 0;
  const result: Usage = {
    input,
    output,
    cacheRead,
    cacheWrite,
    reasoning: nonNegative(outputDetails.reasoning_tokens) ?? undefined,
    totalTokens:
      nonNegative(usage.total_tokens) ??
      input + cacheRead + cacheWrite + output,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
  calculateCost(model, result);
  return result;
}

function validIdentity(value: unknown): value is CodexIdentity {
  return (
    isObject(value) &&
    value.provider === "openai-codex" &&
    value.api === "openai-codex-responses" &&
    nonemptyString(value.model) &&
    value.endpoint === ENDPOINT &&
    value.authMode === "oauth" &&
    nonemptyString(value.accountFingerprint) &&
    value.protocol === PROTOCOL
  );
}

function isCompactionArtifact(value: unknown): value is JsonObject {
  return (
    isObject(value) &&
    value.type === "compaction" &&
    nonemptyString(value.encrypted_content)
  );
}

function isContinuationItem(value: unknown): value is JsonObject {
  return (
    isObject(value) &&
    (value.type === undefined || value.type === "message") &&
    value.role === "user"
  );
}

function isValidArtifact(artifact: unknown[]): boolean {
  return (
    artifact.length > 0 &&
    isCompactionArtifact(artifact.at(-1)) &&
    artifact.slice(0, -1).every(isContinuationItem)
  );
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonemptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function extractAccountId(token: string): string | undefined {
  try {
    const payload: unknown = JSON.parse(
      Buffer.from(token.split(".")[1], "base64url").toString("utf8"),
    );
    if (
      !isObject(payload) ||
      !isObject(payload["https://api.openai.com/auth"])
    ) {
      return undefined;
    }
    const accountId = payload["https://api.openai.com/auth"].chatgpt_account_id;
    return nonemptyString(accountId) ? accountId : undefined;
  } catch {
    return undefined;
  }
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new CodexAdapterError("aborted", "request aborted");
  }
}

function nonNegative(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

function isRetryableStatus(status: number): boolean {
  return [429, 500, 502, 503, 504].includes(status);
}

function retryAfter(headers: Headers): number | undefined {
  const milliseconds = headers.get("retry-after-ms");
  if (milliseconds !== null) {
    const value = Number(milliseconds);
    if (Number.isFinite(value) && value >= 0) {
      return value;
    }
  }
  const retryAfter = headers.get("retry-after");
  if (!retryAfter) {
    return undefined;
  }
  const seconds = Number(retryAfter);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return seconds * 1000;
  }
  const date = Date.parse(retryAfter);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}

function retryDelay(attempt: number): number {
  return Math.min(250 * 2 ** attempt, MAX_RETRY_DELAY_MS);
}

function wait(milliseconds: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    throwIfAborted(signal);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new CodexAdapterError("aborted", "request aborted"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, milliseconds);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
