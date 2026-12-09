import { outputScope, type OutputHost } from "./retained-output.ts";
import {
  SelectionSchema,
  OutputSelector,
  SourceSchema,
  TextContentSchema,
} from "./output-contract.ts";
import { selectOutput } from "./output-selection.ts";

export { OutputSelector, SelectionSchema, SourceSchema, TextContentSchema };

export function readHistoricalOutput(
  host: OutputHost,
  reference: string,
  source: Parameters<ReturnType<typeof outputScope>["readHistorical"]>[1],
  selector?: OutputSelector,
) {
  const record = outputScope(host).readHistorical(reference, source);
  if (!record) {
    return undefined;
  }
  const selected = selectOutput(
    [{ type: "text", text: record.text }],
    selector,
  );
  return {
    ...selected,
    truncated: selected.truncated || record.truncated,
    source: {
      ...record.source,
      execution: record.execution,
      outputComplete: record.outputComplete,
      droppedBytes: record.droppedBytes,
    },
  };
}
