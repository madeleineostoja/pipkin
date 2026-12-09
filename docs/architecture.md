# Architecture

Pipkin is one product with several runtime owners. Split entrypoints make registration, lifecycle, ordering, and failure boundaries explicit; they are not separately supported packages.

## Ordered bundle

The root manifest loads one complete bundle:

1. Sandbox
2. Readonly
3. Context
4. UI
5. Personality
6. Guidance
7. LSP
8. Processes
9. Subagents
10. History
11. Web Fetch
12. Headless Browser
13. Papercuts

Order is a runtime contract. Sandbox and Readonly form the safety prefix. Processes follows LSP and precedes Subagents. Headless Browser follows Web Fetch and owns isolated rendered-page state. Papercuts follows Headless Browser.

The bundle integration suite loads the actual manifest through Pi's loader and verifies inventory, public registration ownership, source provenance, startup and reload behavior, internal imports, and safety ordering.

## Source ownership

Each feature owns a Pi-only registration root at `src/extensions/<feature>/index.ts`. It constructs dependencies, registers with Pi, attaches lifecycle or event handlers, and performs simple wiring. Business behavior and substantial handlers live in responsibility-named modules beside their tests.

Feature subfolders represent cohesive clusters, not a universal template. Do not add generic `internal/`, `src/`, `api/`, or wrapper layers for symmetry.

Generic modules used by at least two features live in `src/lib/`. There is no barrel: consumers import concrete capabilities through `#lib/*`.

## Cross-feature capabilities

Cross-feature coupling is explicit, narrow, typed, and producer-owned.

| Capability                   | Owner          | Consumers            | Purpose                                                                           |
| ---------------------------- | -------------- | -------------------- | --------------------------------------------------------------------------------- |
| `#sandbox/runtime`           | Sandbox        | Subagents            | Snapshot Sandbox state and requested child write mode at child creation           |
| `#sandbox/bash`              | Sandbox        | Processes            | Start a managed execution lease without exposing Sandbox state or child processes |
| `#context/retained-output`   | Context        | Sandbox, Processes   | Reserve and commit immutable execution evidence; authorize retrieval              |
| `#context/historical-output` | Context        | History              | Verify and select a capture linked by an eligible historical branch               |
| `#subagents/archive`         | Subagents      | History              | Locate native child files and validate launch and settlement provenance           |
| `#ui/activity`               | UI             | Processes, Subagents | Publish bounded source-qualified live activity                                    |
| `#ui/status`                 | UI             | Status producers     | Publish immediate footer status without transferring producer ownership           |
| `#lib/ui/*`                  | Shared library | UI consumers         | Reuse concrete presentation helpers                                               |

Consumers never import another feature's registration root. A new mapping requires a real consumer, an acyclic dependency, a narrow producer-owned type, a `package.json#imports` declaration, Pi Jiti/Vitest/TypeScript resolution coverage, and updates to this guide and `AGENTS.md`.

Guidance contributes concise cross-tool strategy and external-content authority through native structured prompt sections. It has no production tool catalogue. Native namespace/exposure metadata owns discovery; `test/bundle/inventory.ts` owns expected public inventory and provenance. Feature descriptions and schemas retain capability details; result owners retain recovery instructions.

UI owns generic presentation, not producer state, cleanup, or terminal delivery. Activity is a bounded live-work projection: producers publish only queued, running, or waiting records and remove them immediately at settlement. Producers provide bounded summary fields, expanded-only records and metrics, and one detail line; UI owns visibility, hierarchy, and header-first line budgeting without interpreting producer roles. The [Activity presentation contract](features/interface-and-personality.md#ui) owns permitted content and expansion behavior. Personality owns voice and identity, including the asynchronous-context fresh-session welcome and naming generation. UI remains the sole Pipkin footer owner. It also owns presentation-only compact resolver adapters for native MCP, codemode, and tool discovery, delegating expanded views to native renderers when available. Feature-owned semantic summaries stay with their behavior owners; both reuse `src/lib/ui/tool-result-renderer.ts`. Unselected tools delegate to Pi's remaining renderer resolvers and registered definitions.

## Native capabilities and discovery

Native Pi exclusively owns MCP, including `/mcp` in unconfigured sessions, native `mcp.json`, discovery, and authentication. Pipkin has no execution adapter, credential abstraction, synthetic identity, environment bridge, or replacement research dispatcher. UI's renderer adapters change only transcript/HTML presentation; they neither register nor execute MCP tools. [Configuration](configuration.md#mcp-servers) owns native setup and the live Figma operator gate.

LSP registers nine `lsp_*` operations with closed inputs and schema-matched structured results, not a dispatcher alias. Registration/projection belongs to `lsp/tool.ts` and `lsp/contracts.ts`; normalization, document synchronization, protocol cancellation, workspace/server routing, and the shared lazy pool remain single runtime owners. No operation registers background diagnostic delivery or on-save checks. [Workflow tools](features/workflow-tools.md#lsp) owns coordinates, freshness, limits, and error codes.

A small decision-shaping public core is directly declared; specialist and follow-up operations are deferred and callable through native codemode, with useful namespaces (`execution`, `lsp`, `headless_browser`, `web`, `agents`, `history`, `papercuts`). Private `explore` is directly declared only in authorized worker sessions. User-enabled native tools remain intact. Native callable-catalogue filtering, not discovery or annotation hints, is the authorization boundary. The CLI supplies native factories; SDK hosts explicitly supply them and bind extensions. [Configuration](configuration.md#native-discovery) owns the exact public exposure inventory, parent settings, diagnostic delivery, and the current slow-startup limitation.

## Separate loaders and explicit coordination

Pi loads entrypoints through separate Jiti instances. Shared pure helpers and typed protocols are safe; mutable module-singleton identity across loader graphs is not.

Web Fetch's scoped console capture uses the process console itself as its explicit identity. Overlapping captures from separate loader graphs share a temporary, reference-counted router on that console; `AsyncLocalStorage` separates operation diagnostics from unrelated output. The last settlement restores console methods and removes the binding. This feature-local containment is not UI-owned or a global logging service; [Web Fetch](features/web-fetch.md#extractor-diagnostics) owns its coverage and limits.

Stateful cross-entrypoint coordination uses an explicit host identity:

- Subagents' coordinator and Sandbox's child-mode handoff are keyed by Pi's event bus.
- Sandbox installs its managed-execution lease binding only after constructing the session runtime and revokes it during shutdown.
- Context installs an event-bus-keyed output-scope binding at session start. Producers freeze scope/branch/source identity before dispatch and retain issued handles across binding revocation. Context imports no producer; the former Context-to-Sandbox edge is absent.
- Each child receives a distinct event bus, full ordered bundle, and isolated extension state. Eligible top-level children have native saved sessions and durable Context output scopes; other children remain in-memory. History discovers the source-owned child archive independently and does not participate in child lifecycle. The SDK allowlist constrains the callable surface, including inherited native codemode and tool search. Subagents binds the worker's selected MCP tools to the parent’s live Pi tool catalogue instead of starting another native manager, so resource access uses the parent’s effective server state. Pi owns loading, authentication and transport. Public agent controls and MCP management commands are unavailable to workers.
- Child Sandbox policy is a spawn-time snapshot, not live synchronization.

On enabled macOS sessions, repository-read-only children deny source and Git writes after dynamic Seatbelt allows, while exempting discovered package `node_modules` trees as disposable Bash runtime state and validated configured generated roots. Direct `write` and `edit` may use only canonical temporary roots and those configured generated roots, never tracked source, Git, or global Pi/Pipkin configuration. Linux has no kernel enforcement. This is trusted-agent accidental-write protection, not hostile-code isolation.

## Shared concurrent files

`src/lib/file-lease.ts` provides OS-backed leases over persistent regular-file anchors. Probing is diagnostic only and never grants mutation authority; the native adapter fails closed when it cannot provide the contract.

`src/lib/git.ts` serializes updates to the repository's common `.git/info/exclude`. Checkout-local features call `ensureGitInfoExclude()` instead of editing the file directly or inventing another lock.

## Lifecycle and state

Long-lived resources start at `session_start` or on demand and dispose idempotently at `session_shutdown`. Features remove direct `pi.events` listeners during disposal. Sandbox bindings and pending child handoffs are also disposed idempotently. Context closes new output admission without awaiting later producer shutdown handlers; issued reservations can still flush. Durable sidecars are not deleted at shutdown. Ephemeral scopes are removed after release and the last capture settles. [Context](features/context.md#storage-and-cleanup) owns storage limits and operator cleanup.

State belongs to the narrowest durable owner:

- UI and agent activity belongs to the session;
- Papercuts belongs to the canonical primary worktree;
- repository policy belongs under Pi's project configuration directory in `pipkin/` (currently `.pi/pipkin/`);
- personal model routing, native Pi credentials, and logs belong under Pi's agent directory.

See [Configuration and state](configuration.md) for concrete paths.

## Testing boundaries

Feature and shared-library tests stay beside their behavior owners and never import an entrypoint. Root Vitest projects isolate suites.

`test/bundle/` owns the assembled-product contract. It catches failures isolated imports cannot: Pi loader resolution, extension inventory, registration provenance, lifecycle order, and unsupported package topology.
