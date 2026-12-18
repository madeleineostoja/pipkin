import { describe, expect, it } from "vitest";
import type { AssistantMessage, Usage } from "@earendil-works/pi-ai";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { getAverageCacheHitRate } from "./cache-hit-rate.js";

function usage(tokens: Partial<Omit<Usage, "cost">> = {}): Usage {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    ...tokens,
  };
}

function assistant(tokens: Partial<Omit<Usage, "cost">>): AssistantMessage {
  return {
    role: "assistant",
    provider: "openai",
    model: "gpt-test",
    api: "openai-responses",
    content: [],
    stopReason: "stop",
    timestamp: 0,
    usage: usage(tokens),
  };
}

describe("getAverageCacheHitRate", () => {
  it("includes all native usage categories once, ignoring renderer and nested-call data", () => {
    const session = SessionManager.inMemory();
    session.appendMessage(
      assistant({ input: 90, cacheRead: 10, output: 30, reasoning: 20 }),
    );
    session.appendMessage({
      role: "toolResult",
      toolCallId: "call",
      toolName: "codemode",
      content: [],
      isError: false,
      timestamp: 0,
      usage: usage({ input: 20, cacheRead: 80 }),
      details: { usage: { ...usage({ input: 9000 }) } },
      nestedCalls: {
        complete: true,
        calls: [
          {
            id: "call/1",
            name: "model_tool",
            status: "ok",
            arguments: { usage: { input: 9000 } },
          },
        ],
      },
    });
    session.appendCompaction(
      "summary",
      null,
      1000,
      { usage: { ...usage({ cacheRead: 9000 }) } },
      false,
      usage({ input: 50, cacheRead: 30, cacheWrite: 20 }),
    );
    session.branchWithSummary(
      session.getLeafId(),
      "branch summary",
      undefined,
      false,
      usage({ input: 100 }),
    );
    session.appendUsage(
      "cache_warm",
      "openai",
      "gpt-test",
      usage({ cacheRead: 100 }),
    );
    session.appendUsage(
      "future_category",
      "openai",
      "gpt-test",
      usage({ cacheWrite: 100 }),
    );

    expect(getAverageCacheHitRate(session.getBranch())).toBeCloseTo(
      (220 / 600) * 100,
    );
  });

  it("counts compacted history on the active branch, not discarded forks", () => {
    const session = SessionManager.inMemory();
    session.appendMessage(assistant({ input: 90, cacheRead: 10 }));
    const fork = session.getLeafId()!;
    session.appendMessage(assistant({ cacheRead: 1000 }));
    session.branch(fork);
    session.appendCompaction("summary", null, 1000);

    expect(getAverageCacheHitRate(session.getBranch())).toBe(10);
  });

  it("omits the metric without cache activity and displays zero for writes alone", () => {
    const session = SessionManager.inMemory();
    expect(getAverageCacheHitRate(session.getBranch())).toBeUndefined();
    session.appendMessage(assistant({ input: 100, output: 50 }));
    expect(getAverageCacheHitRate(session.getBranch())).toBeUndefined();
    session.appendMessage(assistant({ cacheWrite: 10 }));
    expect(getAverageCacheHitRate(session.getBranch())).toBe(0);
  });
});
