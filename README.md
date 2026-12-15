# Codebase MCP Bridge

**A TypeScript MCP server that lets coding agents work on a repository without giving them unrestricted shell access.** Built and maintained by [Boutros Tawaifi](https://github.com/BTawaifi).

[![CI on main](https://github.com/BTawaifi/codebase-mcp-bridge/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/BTawaifi/codebase-mcp-bridge/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

[Quick start](#quick-start) · [Demo](#see-it-work) · [Evaluation evidence](docs/evaluations.md) · [Agent eval harness](evals/agent-task/) · [Tool reference](docs/reference.md)

## What I built

Coding agents need enough access to search, edit and test a codebase. I built the Bridge so those capabilities can be granted separately: a repository boundary, a bounded set of tools, and a short list of validation commands instead of an unrestricted terminal.

`Coding agent → MCP server → trusted repo · reversible edits · approved checks`

- **Control what the agent can do.** The operator chooses trusted workspaces and validation commands. Local clients use stdio; remote clients can use OAuth-protected Streamable HTTP. High-risk commands are off by default.
- **Protect work the agent didn't write.** Mutations record rollback snapshots. Before restoring a snapshot, the Bridge checks whether the affected files still match the post-edit state. A newer edit stops automatic rollback.
- **Keep tool output useful.** Compatible searches share a ripgrep scan; repeated ranges share a file read within a request. Clients can request paths only or plain-text reads when they don't need the JSON metadata.

## See it work

![An agent session through the Bridge: search, a failing test, a patch, a passing test, then three refusals](docs/demo.svg)

`npm run build && npm run demo` replays this against the real server on a throwaway repository. The agent finds a pricing bug, watches the approved test fail, patches it and sees the test pass. Then a human edits the file, and the Bridge refuses to roll the agent's patch back over that edit. It also refuses an attempt to rewrite the npm test script and a read of the Bridge's own OAuth state.

## The strongest proof: the test caught data loss

An older build could roll back its own patch by overwriting a human edit made afterward. The regression workflow applies an agent patch, makes a separate human edit, attempts rollback, and checks that the human edit survives. The older build failed; the updated build refused the stale rollback and still passed ordinary rollback. [See the runnable workflow and evidence](docs/evaluations.md).

| Evidence | Result |
| --- | --- |
| Search batching | Six searches over 3,000 synthetic files: **292 → 76 ms median** and **327 → 87 ms p95**, with matching results across 24 paired Windows runs. This compares two Bridge builds, not Bridge versus native ripgrep. |
| Smaller tool responses | The same 23 fixture reads returned **37% fewer response bytes** in plain-text mode than in compact JSON, with identical file contents. [Replay receipt](docs/eval-evidence/read-replay.json) |
| Real repository | Six lookups on [Hono v4.6.0](https://github.com/honojs/hono/tree/v4.6.0) (424 files) took **2 Bridge calls instead of 12** `rg`/`sed` calls, **40 vs 56 ms median**, with the same matches and first hits. Default JSON returned 49% more bytes than the shell; the new `format: "lines"` brings that to 5% more. [Receipt](docs/eval-evidence/real-repo-hono.json) · `npm run bench:real-repo` |
| Release checks | Version 1.1.0 passes **119 tests and 6 compiled MCP workflows** on Linux and Windows CI. |

The [paired-agent eval](evals/agent-task/) grades final answers and changed files against an independent rubric. In the [recorded plain-text trial](docs/eval-evidence/paired-text-receipt.json), both arms passed **3/3**; the Bridge used 32 calls versus 34 for local tools, but returned more text. The fixtures are synthetic. None of these results measures billed model tokens, model latency, or adoption.

## Project milestones

**First recorded implementation: October 14, 2026.** The [original commit](https://github.com/BTawaifi/codebase-mcp-bridge/commit/9e216fe32479c5e87abc29fd3f488d5371f968df) already contains the MCP server for repository search, file edits, Git, and validation. The milestones below cover the December hardening and evaluation work.

1. **Hardened rollback and OAuth.** Added post-edit verification and hardened local OAuth storage. [Commit](https://github.com/BTawaifi/codebase-mcp-bridge/commit/8fdf99b86d078ee50e357c1a97d529bd7b5f70ea)
2. **Made the claims reproducible.** Added compiled MCP workflow checks, a fixed latency comparison and an offline cost calculator. [Commit](https://github.com/BTawaifi/codebase-mcp-bridge/commit/a74f9856e9374ae98fc3e2630f00a60c91a3be35)
3. **Reduced redundant search work.** Reused scans across compatible requests, including mixed batches. [Commit](https://github.com/BTawaifi/codebase-mcp-bridge/commit/f0164fcd934dc91ab415c612b845826259f143d9)
4. **Shipped the candidate with receipts.** Merged compatibility fixes, opt-in response formats and the paired agent harness after the Linux and Windows checks passed. [Release PR](https://github.com/BTawaifi/codebase-mcp-bridge/pull/12)

**Implementation:** TypeScript, Node.js, MCP SDK, ripgrep, Git, Express/OAuth and GitHub Actions. The Bridge is not a process sandbox. Agents can't change npm scripts, the workspace manifest or package-manager config, so they can't redefine what an approved check runs, and they can't read or write the Bridge's own `.ai-bridge/` state. Approved checks still run with the Bridge process's permissions and execute the repository's code, including tests an agent wrote, so run untrusted agents in a container. Secret filtering is a safeguard rather than a guarantee.

## Quick start

From npm, in the repository you want to serve:

```bash
npx codebase-mcp-bridge            # stdio, for local agents (needs Node 22+ and ripgrep)
npx -p codebase-mcp-bridge codebase-mcp-bridge-http   # optional HTTP endpoint on loopback
```

From source:

```bash
npm ci
npm run build
node dist/stdio.js          # stdio, for local agents
node dist/server.js         # optional HTTP endpoint on loopback
```

Client setup (Codex, Cursor, Antigravity, ChatGPT connector over OAuth) is in [docs/clients.md](docs/clients.md). The full tool reference is in [docs/reference.md](docs/reference.md), and tool-selection guidance for models in [docs/mcp-instructions.md](docs/mcp-instructions.md).

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `BRIDGE_REPO_ROOT` | launch directory | Repository the bridge serves when no `workspaceId` is given |
| `BRIDGE_PORT` | `3030` | HTTP port |
| `BRIDGE_PUBLIC_URL` | `http://localhost:<port>` | OAuth/public issuer URL (set to your tunnel URL) |
| `BRIDGE_ALLOW_UNAUTHENTICATED_LOCAL` | `false` | Skip OAuth for local HTTP; does **not** unlock high-risk tools |
| `BRIDGE_REQUIRE_CLIENT_SECRET` | `true` | Require an OAuth client secret |
| `BRIDGE_SECURITY_STRICT` | `false` | Refuse to start when security warnings exist |
| `BRIDGE_OAUTH_SETUP_SECRET` | unset | Protect dynamic client registration. Required when `BRIDGE_PUBLIC_URL` is not local: the HTTP server refuses to start without it |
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
npm run demo           # scripted agent session (after build)
npm run bench:real-repo   # Bridge vs rg/sed on a pinned Hono checkout
```

Releases: update `CHANGELOG.md` and the version in `package.json`, then push a `v<version>` tag. Keep `server.json` on the same version. The release workflow tests, publishes to npm with provenance, creates the GitHub release and updates the MCP Registry listing. See [CHANGELOG.md](CHANGELOG.md).

## License

MIT. See [LICENSE](LICENSE).
