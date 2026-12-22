import { describe, expect, it, vi } from "vitest";
import type { PermissionPromptUI } from "./permission-prompt.js";
import { promptForPermission } from "./permission-prompt.js";

type FakeUI = PermissionPromptUI & {
  select: ReturnType<typeof vi.fn>;
  input: ReturnType<typeof vi.fn>;
  custom: ReturnType<typeof vi.fn>;
};

function makeUI(options: {
  selected?: string;
  input?: string | undefined;
}): FakeUI {
  return {
    select: vi.fn().mockResolvedValue(options.selected),
    input: vi.fn().mockResolvedValue(options.input),
    custom: vi.fn(),
  } as FakeUI;
}

function abortError(): Error {
  const err = new Error("aborted");
  err.name = "AbortError";
  return err;
}

const choices = [
  { value: "allow", label: "Allow" },
  {
    value: "block",
    label: "Block",
    input: { title: "Reason", placeholder: "why?" },
  },
] as const;

describe("promptForPermission", () => {
  it("returns a selected choice without prompting for input", async () => {
    const ui = makeUI({ selected: "Allow" });

    await expect(
      promptForPermission({
        ui,
        title: "Run command?",
        choices,
      }),
    ).resolves.toEqual({ kind: "selected", value: "allow" });

    expect(ui.select).toHaveBeenCalledWith("Run command?", ["Allow", "Block"]);
    expect(ui.input).not.toHaveBeenCalled();
  });

  it("prompts for input when the selected choice declares input", async () => {
    const ui = makeUI({ selected: "Block", input: "too risky" });

    await expect(
      promptForPermission({ ui, title: "Run command?", choices }),
    ).resolves.toEqual({
      kind: "selected",
      value: "block",
      message: "too risky",
    });

    expect(ui.input).toHaveBeenCalledExactlyOnceWith("Reason", "why?");
  });

  it("returns aborted when select is dismissed", async () => {
    const ui = makeUI({ selected: undefined });

    await expect(
      promptForPermission({ ui, title: "Run command?", choices }),
    ).resolves.toEqual({ kind: "aborted" });
  });

  it("returns aborted when select rejects with AbortError", async () => {
    const ui = makeUI({ selected: "Allow" });
    ui.select.mockRejectedValueOnce(abortError());

    await expect(
      promptForPermission({ ui, title: "Run command?", choices }),
    ).resolves.toEqual({ kind: "aborted" });
  });

  it("returns aborted when input rejects with AbortError", async () => {
    const ui = makeUI({ selected: "Block" });
    ui.input.mockRejectedValueOnce(abortError());

    await expect(
      promptForPermission({ ui, title: "Run command?", choices }),
    ).resolves.toEqual({ kind: "aborted" });
  });

  it("rethrows non-abort select errors", async () => {
    const ui = makeUI({ selected: "Allow" });
    const err = new Error("boom");
    ui.select.mockRejectedValueOnce(err);

    await expect(
      promptForPermission({ ui, title: "Run command?", choices }),
    ).rejects.toBe(err);
  });
});
