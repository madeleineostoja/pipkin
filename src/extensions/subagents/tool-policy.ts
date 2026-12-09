export const MCP_RESOURCE_TOOLS = [
  "list_mcp_resources",
  "list_mcp_resource_templates",
  "read_mcp_resource",
] as const;

export function isMcpToolName(name: string): boolean {
  return (
    name.startsWith("mcp__") || MCP_RESOURCE_TOOLS.some((tool) => tool === name)
  );
}

const excludedFromWorkers = new Set([
  "agent_start",
  "agent_list",
  "agent_inspect",
  "agent_wait",
  "agent_steer",
  "agent_stop",
  "papercut_close",
  "history_search",
  "history_read",
  "edit",
  "write",
]);

export function resolveChildToolNames(input: {
  parentActiveTools: readonly string[];
  allowExplore: boolean;
}): string[] {
  const candidates = new Set(input.parentActiveTools);
  // Review gets a fresh nested Explore tool. Never inherit the parent’s tool,
  // which is bound to that parent and would make recursive Explore possible.
  candidates.delete("explore");
  const selected = [...candidates].filter(
    (name) =>
      !excludedFromWorkers.has(name) &&
      (name !== "process_start" || candidates.has("bash")),
  );
  if (input.allowExplore) {
    selected.push("explore");
  }
  return selected;
}
