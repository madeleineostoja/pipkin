<div align="center">
  <h1>Pipkin</h1>
  <img src="docs/pipkin.png" alt="Pipkin" width="256">
  <p><strong>A small companion for big Pi sessions</strong></p>
  <p>
    <a href="https://github.com/madeleineostoja/pipkin/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/madeleineostoja/pipkin/actions/workflows/ci.yml/badge.svg"></a>
    <img alt="Node.js 24+" src="https://img.shields.io/badge/Node.js-24%2B-339933?logo=nodedotjs&logoColor=white">
    <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  </p>
</div>

Pipkin is an extension bundle for the [Pi](https://pi.dev) coding-agent harness. It adds context pruning with recall, semantic code navigation, bounded web retrieval, managed processes, and macOS repository-write containment.

## Getting started

Pipkin requires Node.js 24 or later and Pi `^1.8.0`. Windows is unsupported. See [Development](docs/development.md#runtime-baseline) for verified versions.

```sh
pi install git:github.com/madeleineostoja/pipkin
```

Configure Pipkin's session naming model in `~/.pi/agent/pipkin/config.json`:

```json
{
  "nickname": "Mads",
  "models": {
    "utility": { "model": "provider/fast-model", "thinking": "minimal" }
  }
}
```

Set the `utility` model preset for automatic session naming. Enable native `codemode`/`tool_search` discovery with `codemode.mode: "on"`; [Configuration and state](docs/configuration.md#native-discovery) owns the settings fragment, validation, model routing, credentials, and durable paths.

## Features

### Safety and context

- **Sandbox** contains model Bash and direct `write`/`edit` calls on macOS. Sandboxed Bash and managed processes use a [system or explicitly approved temp directory](docs/features/safety.md#sandbox-controls). Project `.pi/` files follow workspace write rules. Sandboxed Bash permits FSEvents service lookup for file watchers and scoped PostgreSQL and Chromium IPC. Linux remains instruction-only.
- **Readonly** independently queues confirmations before resolved `edit` and `write` calls.
- **Context** conservatively prunes consumed stale or superseded tool output through native boundary edits, uses Pi’s current model for textual compaction, uses server checkpoints for eligible Codex OAuth sessions with visible failure reasons, session diagnostics and replay recovery guidance, and preserves original results and immutable execution evidence for `read_output`.
- **Processes** runs foreground non-interactive commands while the main agent continues independent work.
- **[Babysit](docs/features/babysit.md)** lets the session agent tend the checked-out GitHub PR (including private repos on GitHub Free), distinguish blocking from non-blocking CI failures, investigate review feedback, publish safe mechanical rebases without asking even when auto-merge is enabled, and bring you decisions in chat.

[Safety →](docs/features/safety.md) · [Context →](docs/features/context.md)

### History and research

- **Project History** lets the main agent find previous conversations and inspect saved evidence across worktrees without resuming the original session.
- Research uses user-configured native documentation MCP, existing `gh` authentication, and `npm search --json`; Pipkin has no research credential abstraction.
- **Web Fetch** retrieves bounded, structured readable content from one public URL without authentication or page JavaScript, and contains noisy extractor console output.
- **Headless Browser** lazily opens a separate browser session with a valid locale for local applications, page state, visual evidence, and navigation.
- **LSP** provides read-only definitions, references, symbols, types, hover information, and diagnostics for supported languages.

[Project History →](docs/features/history.md) · [Native research setup →](docs/configuration.md#native-research-setup) · [Web Fetch →](docs/features/web-fetch.md) · [Headless Browser →](docs/features/browser.md) · [Workflow tools →](docs/features/workflow-tools.md)

### Native external capabilities

Native Pi owns MCP configuration, authentication, discovery, and `/mcp`, including unconfigured sessions. Configure external servers through native Pi.

[Native MCP setup →](docs/configuration.md#mcp-servers)

### Session utilities

- **UI** presents a responsive worktree and branch footer, compact session status, branch cache hit rate, context usage, routed-model identity, collapsible process activity with command previews, and compact MCP/codemode/discovery tool rendering with an overall codemode timer, succinct nested-call identities and outcomes, and native expanded views.
- **[Reader](docs/features/reader.md)** keeps assistant prose at a comfortable width and removes terminal wrapping when copying selections in fullscreen mode.
- **Personality** gives fresh sessions a contextual welcome and unnamed sessions useful titles.
- **Papercuts** records recurring incidental friction only after an agent exercises a workaround and completes or safely continues its actual task, with user-authorized closure through the agent or browser.

[Interface and Personality →](docs/features/interface-and-personality.md) · [Workflow tools →](docs/features/workflow-tools.md)

## Human controls

### Slash commands

| Command               | Purpose                                                                          |
| --------------------- | -------------------------------------------------------------------------------- |
| `/sandbox [on\|off]`  | Inspect or change Sandbox mode for the current session                           |
| `/readonly [on\|off]` | Inspect or change confirmation for `edit` and `write`                            |
| `/processes`          | Inspect and stop current-session managed processes                               |
| `/babysit`            | Tend the checked-out GitHub PR; see [Babysit controls](docs/features/babysit.md) |
| `/history`            | Report project History storage or rebuild its index                              |
| `/papercuts`          | Browse, discuss one finding with the agent, close, and clean up Papercuts        |

Native Pi separately supplies `/mcp` for server management and authentication.

### Keyboard shortcut

| Shortcut | Purpose                                                    |
| -------- | ---------------------------------------------------------- |
| `Ctrl+R` | Toggle Readonly's `edit` and `write` confirmation workflow |

## Model tools

These tools are called by the agent rather than typed as slash commands. A small decision-shaping core is eagerly declared; specialist and follow-up tools use native deferred discovery or codemode. See [Native discovery](docs/configuration.md#native-discovery) for the exact exposure inventory and setup. Native `read`, `edit`, `write`, and other user-enabled built-ins remain available. Discovery never grants permission.

| Tool                                                                             | Purpose                                                                             |
| -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `bash`                                                                           | Run a command with output or explicit status presentation and retained evidence     |
| `output_list`                                                                    | Recover authorized execution capture references                                     |
| `read_output`                                                                    | Read immutable execution output or original transcript content                      |
| `lsp_*`                                                                          | Nine on-demand semantic operations with structured results and diagnostic freshness |
| `process_start`                                                                  | Accept managed foreground work while independent work continues                     |
| `process_list`                                                                   | Recover session-owned process IDs and metadata                                      |
| `process_inspect`                                                                | Immediately capture current process output/state                                    |
| `process_wait`                                                                   | Join finite work without killing it on wait timeout/cancellation                    |
| `process_stop`                                                                   | Stop unneeded work and join cleanup                                                 |
| `history_search`, `history_read`                                                 | Find earlier work and open branch-local evidence                                    |
| `web_fetch`                                                                      | Retrieve bounded readable content from one public URL                               |
| [Headless Browser observations](docs/features/browser.md#observation-operations) | Inspect isolated rendered pages and forward native images                           |
| [Headless Browser actions](docs/features/browser.md#action-operations)           | Strict interactions with compact page outcomes, without implicit snapshots          |
| `papercut_list`                                                                  | List findings on request or check for duplicates before recording                   |
| `papercut_get`                                                                   | Retrieve one finding within the same restricted inspection authority                |
| `papercut_record`                                                                | Record qualifying incidental friction after an exercised workaround                 |
| `papercut_close`                                                                 | Close one finding when explicitly authorized by the user                            |

## Important safety boundaries

Pipkin extensions run with the Pi process's permissions. Sandbox protects against ordinary accidental repository writes by trusted agents; it is not hostile-code isolation. It does not confine extension JavaScript, provider traffic, language servers, remote mutations, inherited credentials, or unrestricted networking. Linux has no kernel enforcement. Use a devcontainer, VM, remote sandbox, or equivalent external boundary for hostile or unattended work.

Read the [Safety guide](docs/features/safety.md) before relying on these boundaries.

## Documentation

- [Configuration and state](docs/configuration.md)
- [Safety](docs/features/safety.md)
- [Context](docs/features/context.md)
- [Project History](docs/features/history.md)

- [Native research setup](docs/configuration.md#native-research-setup)
- [Web Fetch](docs/features/web-fetch.md)
- [Headless Browser](docs/features/browser.md)
- [Native MCP setup](docs/configuration.md#mcp-servers)
- [Interface and Personality](docs/features/interface-and-personality.md)
- [Workflow tools](docs/features/workflow-tools.md)
- [Architecture](docs/architecture.md)
- [Development](docs/development.md)

MIT [LICENSE](LICENSE).
