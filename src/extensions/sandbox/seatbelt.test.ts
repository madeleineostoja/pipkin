import { describe, expect, it } from "vitest";
import type { SandboxPolicy } from "./policy.js";
import {
  SANDBOX_EXECUTABLE,
  SANDBOX_PROFILE,
  sandboxArguments,
  sandboxParameters,
  sandboxProfile,
} from "./seatbelt.js";

const policy: SandboxPolicy = {
  sessionCwd: "/workspace",
  workspaceRoot: "/workspace",
  temporaryRoots: ["/temporary"],
  runtimeRoots: ["/home/user/cache/store"],
  dependencyRoots: [],
  writableRoots: ["/workspace", "/temporary", "/home/user/cache/store"],
  creationRoots: ["/home/user/cache"],
};

describe("Sandbox Seatbelt profile", () => {
  it("is deny-default with narrowed process, device, shared-memory, and network compatibility", () => {
    expect(SANDBOX_PROFILE).toContain("(deny default)");
    expect(SANDBOX_PROFILE).toContain("(allow file-read*)");
    expect(SANDBOX_PROFILE).toContain("(allow network*)");
    expect(SANDBOX_PROFILE).toContain("(allow process-exec)");
    expect(SANDBOX_PROFILE).toContain('(global-name "com.apple.FSEvents")');
    expect(SANDBOX_PROFILE).toContain(
      '(global-name "com.apple.system.opendirectoryd.libinfo")',
    );
    expect(SANDBOX_PROFILE).toContain(
      '(allow file-write-data file-ioctl\n  (literal "/dev/dtracehelper"))',
    );
    expect(SANDBOX_PROFILE).toContain(
      '(allow file-write-data\n  (literal "/dev/tty")\n  (literal "/dev/fd/1")\n  (literal "/dev/fd/2"))',
    );
    expect(SANDBOX_PROFILE).toContain(
      '(allow file-ioctl (regex #"^/dev/ttys[0-9]+$"))',
    );
    expect(SANDBOX_PROFILE).toContain(
      '(ipc-posix-name-regex #"^/__KMP_REGISTERED_LIB_[0-9]+$")',
    );
    expect(SANDBOX_PROFILE).not.toContain('(import "system.sb")');
    expect(SANDBOX_PROFILE).not.toContain("(allow file-ioctl)\n");
    expect(SANDBOX_PROFILE).not.toContain("(allow ipc-posix-shm)\n");
  });

  it("allows PostgreSQL IPC", () => {
    expect(sandboxProfile(policy)).toContain(
      String.raw`(ipc-posix-name-regex #"^/PostgreSQL\.[0-9]+$")`,
    );
    expect(sandboxProfile(policy)).toMatch(
      /^\(allow ipc-sysv-shm ipc-sysv-sem\)$/m,
    );
  });

  it("limits Chromium Mach registration and lookup to browser rendezvous", () => {
    const rule = sandboxProfile(policy).match(
      /^\(allow mach-register mach-lookup\n  \(global-name-regex #"(.+)"\)\)$/m,
    );
    expect(rule).not.toBeNull();
    const service = new RegExp(rule![1]);
    expect("org.chromium.Chromium.MachPortRendezvousServer.1234").toMatch(
      service,
    );
    expect("com.google.Chrome.MachPortRendezvousServer.1234").toMatch(service);
    expect(
      "com.google.chrome.for.testing.MachPortRendezvousServer.1234",
    ).toMatch(service);
    expect(
      "org.chromium.Chromium.crashpad.child_port_handshake.1234",
    ).not.toMatch(service);
    expect("com.example.Other.MachPortRendezvousServer.1234").not.toMatch(
      service,
    );
    expect(
      "org.chromium.Chromium.MachPortRendezvousServer.1234.extra",
    ).not.toMatch(service);
  });

  it("generates parameterized recursive and exact creation authority", () => {
    const profile = sandboxProfile(policy);
    expect(profile).toContain('(literal (param "root0"))');
    expect(profile).toContain('(subpath (param "root0"))');
    expect(profile).toContain('(literal (param "create0"))');
    expect(profile).not.toContain("/workspace");
    expect(profile).not.toContain("/home/user/cache");
  });

  it("marks a protected invocation's default denial without widening policy", () => {
    const marker = "PIPKIN_ABC123";
    const profile = sandboxProfile(policy, marker);
    expect(profile).toContain(`(deny default (with message "${marker}"))`);
    expect(profile).not.toContain("(deny default)\n");
    expect(() => sandboxProfile(policy, 'PIPKIN_bad"')).toThrow(
      "invalid denial marker",
    );
  });

  it("keeps Git writable while locking global configuration", () => {
    const workspaceWrite: SandboxPolicy = {
      ...policy,
      git: {
        worktreeRoot: "/workspace",
        worktreeGitDir: "/workspace/.git",
        commonGitDir: "/workspace/.git",
      },
      configurationRoots: ["/home/user/.pi/agent"],
    };
    const arguments_ = sandboxArguments({
      policy: workspaceWrite,
      shell: { shell: "/bin/bash", args: ["-s"] },
    });
    expect(arguments_).toEqual(
      expect.arrayContaining(["-D", "locked0=/home/user/.pi/agent"]),
    );
    expect(arguments_).not.toContain("locked0=/workspace/.git");
    expect(sandboxProfile(workspaceWrite)).not.toContain('(param "locked1")');
  });

  it("uses stable, separate parameter arguments and stdin shell launch", () => {
    const args = sandboxArguments({
      policy,
      shell: { shell: "/bin/bash", args: ["-s"] },
      marker: "PIPKIN_ABC123",
    });
    expect(SANDBOX_EXECUTABLE).toBe("/usr/bin/sandbox-exec");
    expect(args.slice(0, 8)).toEqual([
      "-D",
      "root0=/workspace",
      "-D",
      "root1=/temporary",
      "-D",
      "root2=/home/user/cache/store",
      "-D",
      "create0=/home/user/cache",
    ]);
    expect(args).toEqual(
      expect.arrayContaining([
        "-p",
        sandboxProfile(policy, "PIPKIN_ABC123"),
        "/bin/bash",
        "-s",
      ]),
    );
    expect(
      args.filter((value, index) => args[index - 1] === "-D"),
    ).toHaveLength(4);
  });

  it("rejects malformed roots and unrelated creation grants before launch", () => {
    expect(() => sandboxParameters(["relative"])).toThrow(
      "invalid writable roots",
    );
    expect(() => sandboxParameters(["/one", "/one"])).toThrow(
      "invalid writable roots",
    );
    expect(() =>
      sandboxArguments({
        policy: { ...policy, creationRoots: ["/unrelated"] },
        shell: { shell: "/bin/bash", args: ["-s"] },
      }),
    ).toThrow("invalid writable roots");
  });
});
