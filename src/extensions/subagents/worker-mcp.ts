import type {
  ExtensionToolContext,
  ToolDefinition,
  ToolInfo,
} from "@earendil-works/pi-coding-agent";
import type { TSchema } from "typebox";
import { isMcpToolName } from "./tool-policy.js";

// Ordinary worker tools are loaded by name into the child’s bundle. MCP tools
// instead belong to the parent’s live native manager, including the effective
// server access behind generic resource tools such as read_mcp_resource.
export function inheritMcpTools(
  parent: Partial<Pick<ExtensionToolContext, "tools">>,
  catalogue: readonly ToolInfo[],
): ToolDefinition[] {
  const metadata = new Map(catalogue.map((info) => [info.name, info]));
  return (parent.tools ?? []).flatMap((tool): ToolDefinition[] => {
    const info = metadata.get(tool.name);
    if (!info || !isMcpToolName(tool.name) || info.exposure === "hidden") {
      return [];
    }
    return [
      {
        ...tool,
        parameters: tool.parameters as TSchema,
        exposure: info.exposure,
        namespace: info.namespace,
        annotations: info.annotations,
        execute: async (id, params, signal, onUpdate) => {
          // Check the parent’s current callable catalogue before dispatch.
          const current = parent.tools?.find(({ name }) => name === tool.name);
          if (!current) {
            throw new Error(
              `MCP tool ${tool.name} is no longer available in the parent session.`,
            );
          }
          return current.execute(id, params, signal, onUpdate);
        },
      },
    ];
  });
}
