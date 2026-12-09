import type { UserMessage } from "@earendil-works/pi-ai";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  collectPersonalityContext,
  type PersonalityContext,
} from "./context.js";
import { completeText } from "#lib/complete";
import type { ModelPreset } from "#lib/config";
import { parseModelRef } from "#lib/model-ref";
import { buildTitlePrompt, sanitizeTitle } from "./utils.js";

export type SessionNameOptions = {
  utility: ModelPreset | undefined;
  utilityIssue: string | undefined;
  configPath: string;
};

type NamingInput = {
  promptText: string | readonly string[];
  context?: PersonalityContext;
};

export type SessionNameResult =
  | { outcome: "success"; title: string }
  | { outcome: "preflight-failure"; message: string }
  | { outcome: "aborted" }
  | { outcome: "invalid-output"; raw?: string; message?: string }
  | { outcome: "unknown-error"; message: string };

export async function generateSessionName(
  ctx: ExtensionContext,
  { utility, utilityIssue, configPath }: SessionNameOptions,
  input: NamingInput,
  signal: AbortSignal,
): Promise<SessionNameResult> {
  const fallback = fallbackTitle(input);
  if (signal.aborted) {
    return { outcome: "aborted" };
  }
  try {
    if (!utility) {
      if (fallback) {
        return { outcome: "success", title: fallback };
      }
      return {
        outcome: "preflight-failure",
        message: `Pipkin config ${configPath}: utility preset ${utilityIssue ?? "is unavailable"}.`,
      };
    }
    const parsed = parseModelRef(utility.model);
    if (!parsed) {
      return {
        outcome: "preflight-failure",
        message: `Pipkin config ${configPath}: utility preset is invalid.`,
      };
    }
    const model = ctx.modelRegistry.find(parsed.provider, parsed.id);
    if (!model) {
      return {
        outcome: "preflight-failure",
        message: `Model not found: ${utility.model}`,
      };
    }

    const context =
      input.context ??
      (ctx.cwd && ctx.sessionManager
        ? await collectPersonalityContext(ctx, signal)
        : undefined);
    if (signal.aborted) {
      return { outcome: "aborted" };
    }
    const { systemPrompt, userText } = buildTitlePrompt(
      input.promptText,
      context,
    );
    const userMessage: UserMessage = {
      role: "user",
      content: [{ type: "text", text: userText }],
      timestamp: Date.now(),
    };
    const result = await completeText(
      model,
      { systemPrompt, messages: [userMessage] },
      { maxTokens: 1024, signal },
      ctx.modelRegistry,
    );

    if (!result.ok) {
      if (result.reason === "aborted") {
        return { outcome: "aborted" };
      }
      if (result.reason === "error") {
        return {
          outcome: "unknown-error",
          message: result.message || "Provider returned an error",
        };
      }
      if (fallback) {
        return { outcome: "success", title: fallback };
      }
      if (result.reason === "length") {
        return {
          outcome: "invalid-output",
          raw: result.text,
          message: "Model hit token limit without producing text",
        };
      }
      return { outcome: "invalid-output", raw: result.text };
    }

    const title = sanitizeTitle(result.text);
    if (!title) {
      return fallback
        ? { outcome: "success", title: fallback }
        : { outcome: "invalid-output", raw: result.text };
    }
    return { outcome: "success", title };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { outcome: "unknown-error", message };
  }
}

function fallbackTitle(input: NamingInput): string | null {
  const prompt = (
    Array.isArray(input.promptText) ? input.promptText : [input.promptText]
  )
    .map((value) => value.trim())
    .find(Boolean);
  return prompt ? sanitizeTitle(prompt) : null;
}
