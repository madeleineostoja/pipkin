import {
  mkdtempSync,
  mkdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { decideDirectMutation, decideDirectWrite } from "./direct.js";
import type { SandboxPolicy } from "./policy.js";

const directories: string[] = [];

afterEach(() => {
  while (directories.length) {
    rmSync(directories.pop()!, { force: true, recursive: true });
  }
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "pipkin-sandbox-direct-"));
  directories.push(root);
  const workspace = join(root, "workspace");
  const outside = join(root, "workspace-copy");
  const temporaryRoot = join(root, "temporary");
  mkdirSync(workspace);
  mkdirSync(outside);
  mkdirSync(temporaryRoot);
  const canonicalTemporaryRoot = realpathSync(temporaryRoot);
  const canonicalWorkspace = realpathSync(workspace);
  const policy: SandboxPolicy = {
    sessionCwd: canonicalWorkspace,
    workspaceRoot: canonicalWorkspace,
    temporaryRoots: [canonicalTemporaryRoot],
    runtimeRoots: [],
    dependencyRoots: [],
    writableRoots: [canonicalWorkspace, canonicalTemporaryRoot],
    creationRoots: [],
  };
  return {
    outside: realpathSync(outside),
    policy,
    temporaryRoot: canonicalTemporaryRoot,
    workspace: canonicalWorkspace,
  };
}

describe("Sandbox direct writes", () => {
  it("allows workspace files and missing descendants", () => {
    const { policy, workspace } = fixture();
    expect(decideDirectWrite("file.txt", policy)).toMatchObject({
      kind: "allow",
      target: join(workspace, "file.txt"),
    });
    expect(
      decideDirectWrite(join(workspace, "new", "file.txt"), policy).kind,
    ).toBe("allow");
    expect(decideDirectWrite(workspace, policy).kind).toBe("allow");
  });

  it("allows files and missing descendants under canonical temporary roots", () => {
    const { policy, temporaryRoot } = fixture();
    expect(decideDirectWrite(join(temporaryRoot, "file.txt"), policy)).toEqual({
      kind: "allow",
      target: join(temporaryRoot, "file.txt"),
    });
    expect(
      decideDirectWrite(join(temporaryRoot, "new", "file.txt"), policy).kind,
    ).toBe("allow");
  });

  it("rejects traversal, prefix lookalikes, and symlink escapes", () => {
    const { outside, policy, temporaryRoot, workspace } = fixture();
    writeFileSync(join(outside, "file.txt"), "outside");
    symlinkSync(join(outside, "file.txt"), join(workspace, "file-link"));
    symlinkSync(outside, join(workspace, "directory-link"));
    symlinkSync(join(outside, "missing.txt"), join(workspace, "dangling-link"));
    for (const [path, target] of [
      [join(outside, "file.txt"), join(outside, "file.txt")],
      ["../workspace-copy/file.txt", join(outside, "file.txt")],
      ["file-link", join(outside, "file.txt")],
      ["directory-link/new.txt", join(outside, "new.txt")],
      ["dangling-link", join(outside, "missing.txt")],
      [
        join(temporaryRoot, "..", "workspace-copy", "outside.txt"),
        join(outside, "outside.txt"),
      ],
    ]) {
      expect(decideDirectWrite(path, policy)).toMatchObject({
        kind: "deny",
        reason:
          "Sandbox: direct writes must stay in the workspace or a temporary root.",
        ...(target ? { target } : {}),
      });
    }
  });

  it("applies Pi path normalization before containment", () => {
    const { outside, policy } = fixture();
    const outsideFile = join(outside, "outside.txt");
    for (const path of [
      `@${outsideFile}`,
      pathToFileURL(outsideFile).toString(),
      "~/pipkin-sandbox-outside.txt",
    ]) {
      expect(decideDirectWrite(path, policy).kind).toBe("deny");
    }
  });

  it("uses the same containment decision for write and edit and rejects malformed paths", () => {
    const { policy, workspace } = fixture();
    for (const tool of ["write", "edit"] as const) {
      expect(
        decideDirectMutation({
          tool,
          input: { path: "inside.txt" },
          policy,
        }),
      ).toMatchObject({ kind: "allow", target: join(workspace, "inside.txt") });
    }
    for (const path of [undefined, "", "inside\0.txt"]) {
      expect(decideDirectWrite(path, policy)).toMatchObject({ kind: "deny" });
    }
    symlinkSync("loop", join(workspace, "loop"));
    expect(decideDirectWrite("loop", policy)).toEqual({
      kind: "deny",
      reason: "Sandbox: filesystem path is invalid.",
    });
  });

  it("allows temporary roots while keeping repository roots protected in repository-read-only mode", () => {
    const { policy, temporaryRoot, workspace } = fixture();
    expect(
      decideDirectWrite(
        join(temporaryRoot, "review.txt"),
        policy,
        "repository-read-only",
      ),
    ).toMatchObject({ kind: "allow" });
    expect(
      decideDirectWrite("source.ts", policy, "repository-read-only"),
    ).toMatchObject({
      kind: "deny",
      reason:
        "Sandbox: repository-read-only children cannot modify the repository.",
      target: join(workspace, "source.ts"),
    });
  });

  it("applies workspace modes to project configuration but always protects global configuration", () => {
    const { policy, temporaryRoot, workspace } = fixture();
    const configured = join(workspace, "generated");
    mkdirSync(configured);
    const globalConfig = join(temporaryRoot, "agent");
    const configuredPolicy = {
      ...policy,
      git: {
        worktreeRoot: workspace,
        worktreeGitDir: join(workspace, ".git"),
        commonGitDir: join(workspace, ".git"),
      },
      configuredWritableRoots: [realpathSync(configured)],
      configurationRoots: [globalConfig],
    };
    expect(
      decideDirectWrite(
        "generated/result.txt",
        configuredPolicy,
        "repository-read-only",
      ),
    ).toMatchObject({ kind: "allow" });
    expect(
      decideDirectWrite(
        ".pi/mcp.json",
        configuredPolicy,
        "repository-read-only",
      ),
    ).toMatchObject({
      kind: "deny",
      reason: expect.stringContaining("cannot modify the repository"),
    });
    expect(
      decideDirectWrite(".git/index", configuredPolicy, "workspace-write"),
    ).toMatchObject({ kind: "allow" });
    expect(
      decideDirectWrite(".git/index", configuredPolicy, "repository-read-only"),
    ).toMatchObject({
      kind: "deny",
      reason: expect.stringContaining("Git administration"),
    });
    expect(
      decideDirectWrite(".pi/mcp.json", configuredPolicy, "workspace-write"),
    ).toMatchObject({ kind: "allow" });
    for (const mode of ["workspace-write", "repository-read-only"] as const) {
      expect(
        decideDirectWrite(
          join(globalConfig, "mcp.json"),
          configuredPolicy,
          mode,
        ),
      ).toMatchObject({
        kind: "deny",
        reason: expect.stringContaining("global Pi configuration"),
      });
    }
  });

  it("keeps direct mutation repository-read-only even for dependency runtime state", () => {
    const { policy, workspace } = fixture();
    const dependencyRoot = join(workspace, "node_modules");
    mkdirSync(dependencyRoot);
    const dependencyPolicy = {
      ...policy,
      dependencyRoots: [realpathSync(dependencyRoot)],
    };

    expect(
      decideDirectWrite(
        "node_modules/.vite/results.json",
        dependencyPolicy,
        "repository-read-only",
      ),
    ).toMatchObject({
      kind: "deny",
      reason:
        "Sandbox: repository-read-only children cannot modify the repository.",
    });
  });

  it("retains the session-subdirectory base while checking the worktree root", () => {
    const { policy, workspace } = fixture();
    const child = join(workspace, "child");
    mkdirSync(child);
    const nestedPolicy = { ...policy, sessionCwd: child };
    expect(decideDirectWrite("from-child.txt", nestedPolicy)).toMatchObject({
      kind: "allow",
      target: join(child, "from-child.txt"),
    });
    expect(decideDirectWrite("../sibling.txt", nestedPolicy).kind).toBe(
      "allow",
    );
  });
});
