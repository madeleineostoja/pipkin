import { describe, expect, it } from "vitest";
import { resolveChildToolNames } from "./tool-policy.ts";

describe("worker tools", () => {
  it("inherits parent evidence capabilities but not mutation of the checkout or parent lifecycle controls", () => {
    expect(
      resolveChildToolNames({
        parentActiveTools: [
          "read",
          "write",
          "edit",
          "agent_start",
          "agent_stop",
          "papercut_record",
          "papercut_close",
          "mcp__fixture__operation",
          "read_mcp_resource",
          "process_start",
          "explore",
        ],
        allowExplore: false,
      }),
    ).toEqual([
      "read",
      "papercut_record",
      "mcp__fixture__operation",
      "read_mcp_resource",
    ]);
  });
});
