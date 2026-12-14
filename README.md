# Codebase MCP Bridge

[![CI on main](https://github.com/BTawaifi/codebase-mcp-bridge/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/BTawaifi/codebase-mcp-bridge/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**Fast repo search. Reversible edits. No shell by default.**

Give coding agents a focused set of [MCP](https://modelcontextprotocol.io) tools to search a repository, make a patch, and run checks you approve. The bridge handles the repository boundaries, output limits, and rollback; your agent decides what to do next. No bundled prompts, required workflows, or model API key.

[Quick start](#quick-start) · [Client setup](docs/clients.md) · [Tool reference](docs/reference.md) · [Reproduce the benchmarks](docs/evaluations.md)

## Faster searches, fewer round trips

Batch up to ten searches in a single call. Compatible literal queries share one fresh ripgrep scan per glob, including queries without a glob. Regex and context queries still work through their own path. No persistent search-result cache.

| Six searches through local MCP | Median before → after | p95 before → after |
| --- | ---: | ---: |
| 120 files, no glob | 82 → 35 ms | 99 → 41 ms |
| 3,000 files, no glob | **292 → 76 ms** | **327 → 87 ms** |
| 3,000 files, mixed globs | 335 → 101 ms | 464 → 130 ms |

These are local Windows measurements on generated fixtures, compared with the previous bridge build. Each workload used 24 interleaved A/B pairs and checked that the full result matched. Already-batched searches with a shared glob stayed around 33 ms on the 120-file fixture. This measures search, not model inference. See the [evaluation report](docs/evaluations.md) for controls, limitations, and the benchmark command.

## Guardrails that do real work

- **Rollback respects newer edits.** A patch snapshots the affected files. If you edit one afterward, rollback refuses to overwrite it. The evaluation checks both exact restoration and preservation of a newer edit.
- **Agents only see workspaces you trust.** The operator grants repository access through the CLI. Search filters secret-bearing files, and reads can redact recognized secret patterns. Treat filtering as a safeguard, not a substitute for keeping secrets out of agent workspaces.
- **Validation is allowlisted.** Run configured project checks without handing the model an unrestricted shell. Those checks still execute with the bridge process's permissions; this is **not** a sandbox.
- **Output stays bounded.** Batched searches and file reads have server-side limits, file discovery is paginated, and the bridge tells you when output is truncated or capped.
- **Local first, HTTP when needed.** Use stdio for local clients or Streamable HTTP with OAuth. High-risk tools remain blocked over HTTP unless the operator explicitly enables them.


## Tools

| Group | Tools | Notes |
|---|---|---|
| Workspace | `workspace.list`, `workspace.status` | `workspaceId` is optional; defaults to the repo the server started in |
| Code | `code.search`, `code.read`, `code.symbols`, `code.references` | Text/regex search and file globbing; incremental lexical symbol cache. `code.references` is explicitly *low-confidence lexical*, not an LSP graph. |
| Edits | `code.patch`, `code.write`, `code.delete`, `code.rollback` | All mutations snapshot for rollback |
| Git | `git.status`, `git.diff`, `git.commit`, `git.push` | `git.commit` can stage and commit only given paths. An invalid diff base fails instead of silently picking another. `git.push` is treated as high risk. |
| Validation | `validation.run`, `command.run` | Allowlisted checks; `command.run` is an opt-in, time- and output-bounded escape hatch |

Typical small fix: `code.search` → `code.read` → `code.patch` → `validation.run`.

## Evaluations

See the [reproducible evaluation report](docs/evaluations.md) for the rollback before/after, local tool latency, and how to calculate model cost from recorded usage. Run the functional workflows with `npm run build && npm run eval`.

## Quick start

```bash
npm ci
npm run build
node dist/stdio.js          # stdio, for local agents
node dist/server.js         # optional HTTP endpoint on loopback
```

Client setup (Claude, Codex, Cursor, Antigravity, ChatGPT connector over OAuth) is in [docs/clients.md](docs/clients.md). The full tool reference is in [docs/reference.md](docs/reference.md), and tool-selection guidance for models in [docs/mcp-instructions.md](docs/mcp-instructions.md).

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `BRIDGE_REPO_ROOT` | launch directory | Repository the bridge serves when no `workspaceId` is given |
| `BRIDGE_PORT` | `3030` | HTTP port |
| `BRIDGE_PUBLIC_URL` | `http://localhost:<port>` | OAuth/public issuer URL (set to your tunnel URL) |
| `BRIDGE_ALLOW_UNAUTHENTICATED_LOCAL` | `false` | Skip OAuth for local HTTP; does **not** unlock high-risk tools |
| `BRIDGE_REQUIRE_CLIENT_SECRET` | `true` | Require an OAuth client secret |
| `BRIDGE_SECURITY_STRICT` | `false` | Refuse to start when security warnings exist |
| `BRIDGE_OAUTH_SETUP_SECRET` | unset | Protect dynamic client registration |
| `BRIDGE_ALLOW_HIGH_RISK_HTTP` | `false` | Allow `git.push` / `command.run` over HTTP |
| `BRIDGE_ENABLE_COMMAND_RUN` | `false` | Enable `command.run` |
| `BRIDGE_MAX_COMMAND_OUTPUT_BYTES` | `50000` | Raw command output cap |
| `CODEBASE_MCP_WORKSPACE_MANIFEST` | unset | Override the validation-command manifest |

For remote access, follow the [HTTP safety checklist](docs/clients.md#http-safety) before starting a tunnel.

All settings, including limits, ripgrep and diagnostics, are listed in [`.env.example`](.env.example). Trust another repository: `npm run workspace -- trust "C:\path\to\repo" my-repo`.

The repository’s `.ai-bridge/` directory may contain rollback copies and OAuth credentials. Keep it private and out of Git.

## Project layout

```text
src/
  createBridgeServer.ts   tool registration, input schemas and limits
  server.ts / stdio.ts    HTTP (Express + OAuth) and stdio entry points
  workspace-cli.ts        operator CLI for trusted workspaces
  config/                 path allowlist, validation commands, workspace manifest
  services/               repo (search/read), indexer (symbols), patches (diff + rollback),
                          git, policy + security (risk and secret rules), oauth, audit, workspaces
tests/                    node:test suites: tool bounds, security, OAuth, patching, git, routing, performance
```

## Development

```bash
npm run typecheck
npm test          # typecheck + node:test suites
npm run build
npm run lint:scripts   # PowerShell syntax check (Windows)
```

## License

MIT. See [LICENSE](LICENSE).
