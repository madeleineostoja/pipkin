import { describe, expect, it } from "vitest";
import { WideSelectList } from "./wide-select-list.js";

function list(
  entries: ConstructorParameters<typeof WideSelectList<string>>[0]["entries"],
) {
  return new WideSelectList({
    entries,
    maxVisible: 3,
    selectedPrefix: (text) => `<${text}>`,
  });
}

describe("WideSelectList", () => {
  it("skips sections and preserves a stable selection or nearest item", () => {
    const current = list([
      { kind: "section", label: "Active" },
      { kind: "item", value: "a", data: "a", elastic: "first" },
      { kind: "section", label: "Retained" },
      { kind: "item", value: "b", data: "b", elastic: "second" },
    ]);

    current.handleInput("\x1b[B");
    expect(current.getSelectedItem()?.value).toBe("b");
    current.setSelectedValue("missing", 2);
    expect(current.getSelectedItem()?.value).toBe("b");
  });

  it("scrolls selected rows into view while keeping labels non-selectable", () => {
    const current = list([
      { kind: "section", label: "Active" },
      ...["one", "two", "three", "four"].map((value) => ({
        kind: "item" as const,
        value,
        data: value,
        elastic: value,
      })),
    ]);

    current.handleInput("\x1b[B");
    current.handleInput("\x1b[B");
    current.handleInput("\x1b[B");
    expect(current.getSelectedItem()?.value).toBe("four");
    expect(current.render(30).join("\n")).toContain("four");
    expect(current.render(30).join("\n")).not.toContain("Active");
  });
});
