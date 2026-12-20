# Safety

Pipkin has two independent controls:

- **Sandbox** limits where model Bash and direct `write`/`edit` calls may write.
- **Readonly** asks for confirmation before resolved `edit` and `write` calls.

Neither is hostile-code isolation. Pipkin extensions still run with the Pi process's permissions.

## Platform behavior

| Platform or state            | Model Bash and direct writes                                                                                           |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Enabled macOS session        | Seatbelt-confined Bash and canonical workspace/temporary-root checks for direct `write`/`edit`                         |
| Linux                        | `sandbox unavailable`; ordinary local Bash and instruction-only repository preservation                                |
| macOS initialization failure | Sandbox reports unavailable and blocks model Bash/direct mutation until the operator explicitly chooses `/sandbox off` |

Sandbox starts enabled for each macOS session. Toggles apply to later calls in that session, not already-running processes or other sessions.

## Sandbox controls

| Command        | Effect                                                                                             |
| -------------- | -------------------------------------------------------------------------------------------------- |
| `/sandbox`     | Open Mode, confirmed-denial, and policy controls; inspect bounded write denials and labeled detail |
| `/sandbox on`  | Enable protection for later model Bash/direct-tool calls in the current session                    |
| `/sandbox off` | Disable protection for later calls in the current session                                          |

The footer shows `sandbox` while enabled, `sandbox off` after explicit disable, and warning-yellow `sandbox (N)` with the active-runtime denial count after confirmed direct-tool or kernel Bash write denial. `/sandbox` lists recent denials newest first; its policy page reports effective write authority.

On macOS, model Bash runs through `/usr/bin/sandbox-exec`. Configured global and ignored/untracked project `sandbox.writable` roots are resolved once at session start and apply equally to Bash, managed Processes, and direct `write`/`edit`. Global Pi and Pipkin configuration stay read-only. Project `.pi/` files follow normal workspace write rules. This does not change whether native Pi trusts or loads project configuration. See [Configuration](../configuration.md#sandbox-writable-roots) for the bounded path syntax and validation rules.

Sandboxed Bash and managed Processes receive a canonical `TMPDIR` from the session policy. The automatic roots are macOS’s per-user temporary directory (queried independently of the environment), `/tmp`, and `/var/tmp`. A host `TMPDIR` is a preference, not a grant: it must be within a system temp root or an explicitly configured writable root. Otherwise the launch uses an approved system temp root. If no temp root is approved, they receive no `TMPDIR`. Later environment changes don't add writable roots; unsandboxed launches keep their normal environment.

Sandbox admits the canonical repository workspace, required Git administration, canonical temporary roots, valid discovered `node_modules` dependency trees, npm's effective environment-selected or default cache, the effective `XDG_CACHE_HOME` (default `~/.cache`), and `~/Library/Caches` on macOS. Cache candidates are canonicalized and fail closed when an environment override overlaps workspace, Git, home/root, executable, or configuration authority. These broad standardized cache roots are disposable and reproducible. Persistent state is not: it can contain trust, profiles, locks, or executable selection. Therefore pnpm stores and pnpm/gh state require an explicit valid global `sandbox.writable` root; broad `~/.local/state` remains denied. Ordinary pnpm, gh, Nix, and mise caches remain writable when they use those standardized cache locations, but no vendor-specific cache or state discovery occurs.

The built-in macOS profile permits signals, including `SIGTERM`, to processes in the same sandbox. To stop work across Bash calls, start it as a managed Process and use `process_stop`; that stops the owned process group without granting authority over unrelated PIDs. From an unsandboxed macOS terminal, `PIPKIN_SEATBELT_SMOKE=1 npm test -- src/extensions/sandbox/bash.test.ts` exercises the installed kernel profile.

Sandbox permits file watchers to look up the macOS `com.apple.FSEvents` Mach service. This permission is not limited to writable roots and does not grant write access.

On macOS, Sandbox permits System V shared memory and semaphores and the POSIX shared-memory lifecycle for names of the form `/PostgreSQL.<digits>`. This lets local PostgreSQL use its normal dynamic shared memory backend without a per-project override. Other applications do not gain a general POSIX shared-memory grant. These permissions apply to subprocesses and are not scoped to the checkout; they can reach IPC objects the current user already has permission to access.

On macOS, Sandbox also permits Mach registration and lookup of PID-suffixed rendezvous services for Chromium, Google Chrome, and Chrome for Testing, regardless of launcher. This allows the browser and its helpers to find each other; it does not grant other browser-specific permissions. The rule matches service names, not executable identity, so any subprocess can use matching names.

Sandbox owns the single model `bash` operation and current-host managed foreground execution leases. Bash output/status presentation and Context retention do not add a confinement boundary. Native nested calls traverse the same tool hooks, including Readonly and direct-tool restrictions; codemode JavaScript and annotations are not the confinement boundary. User `!` and `!!` shell execution remains ordinary user-controlled Bash on every platform.

## Managed-process safety

Managed commands must remain foreground and non-interactive. Do not use `&`, `nohup`, daemonization, terminal attachment, or input.

Start a process only when useful independent work can continue. Use `process_wait` only for finite processes expected to terminate. Inspect servers, watchers, and other long-lived processes with `process_inspect` whenever newer status or output is needed; wait timeout/cancellation leaves the process alive. Choose status presentation when status is enough, and stop unneeded work explicitly. `/processes` provides current-session inspection and direct stop controls; it does not expose arbitrary PID management.

Each runtime permits at most eight active processes, retains at most 32 records and 1 MiB of output per record, and closes with the session.

## Trust boundary and non-goals

Sandbox still permits broad reads, unrestricted networking, repository destruction, and shared Git-state changes within admitted roots. Sandbox does not confine:

- extension JavaScript or extension-owned processes;
- provider traffic or Web Fetch;
- language servers or custom tools;
- remote mutations or inherited credentials;
- hostile repository code.

Web Fetch separately validates public targets, but browser resolution after host validation leaves a DNS-rebinding window. Its requests and temporary artifacts are outside Sandbox and Readonly mediation. Headless Browser likewise owns its Chromium process and network activity outside those controls. Headless Browser validates only model-requested top-level credential-free HTTP(S) URLs; redirects, subresources, and loaded pages can still reach private services.

Use a devcontainer, VM, remote sandbox, or equivalent external boundary for hostile or unattended work.

## Readonly

Readonly controls only resolved `edit` and `write` calls. Pi shows its native edit/write preview first; Readonly then asks only for the action and target, with `Allow`, `Allow for session`, or `Deny`. Choosing `Deny` prompts for a reason, which is returned to the agent with the blocked change. Concurrent approvals queue one at a time, including denial-reason input, so batched edits cannot replace each other's prompts. `Allow for session` also releases queued calls without further prompts; cancelled queued calls remain blocked.

| Control         | Effect                                          |
| --------------- | ----------------------------------------------- |
| `/readonly`     | Inspect or toggle the current confirmation mode |
| `/readonly on`  | Require confirmation                            |
| `/readonly off` | Disable confirmation                            |
| `Ctrl+R`        | Toggle the same workflow                        |

Readonly and Sandbox remain independent: approving an edit does not expand Sandbox reachability, and disabling Sandbox does not disable Readonly. Where Pi cannot show an interactive prompt, Readonly steps aside.
