# Changelog

## 1.1.0 - 2026-12-15

### Security
- Agents can no longer change npm scripts, the workspace manifest or package-manager config (`.npmrc`, `.yarnrc`, `.yarnrc.yml`, `.pnpmfile.cjs`), so an approved check such as `npm test` can't be redefined into another command. Dependency edits to package.json still work.
- The Bridge's own `.ai-bridge/` state (OAuth clients and tokens, rollback copies, audit log) is excluded from agent reads and writes.
- The HTTP server refuses to start on a non-local `BRIDGE_PUBLIC_URL` without `BRIDGE_OAUTH_SETUP_SECRET`, and compares the secret in constant time.

### Added
- Installable from npm: `npx codebase-mcp-bridge` starts the stdio server in the current repository; `codebase-mcp-bridge-http` starts the HTTP server.
- `code.search` accepts `format: "lines"` for grep-style `path:line:text` output with the same matches, limits and warnings as JSON.
- `npm run demo`: a scripted agent session against the real server, also rendered as `docs/demo.svg`.
- `npm run bench:real-repo`: compares Bridge lookups with plain `rg`/`sed` calls on a pinned open-source repository.
- Release workflow: pushing a version tag tests the package, publishes it to npm with provenance, creates the GitHub release and lists the server in the official MCP Registry (`server.json`).

### Changed
- `typescript` moved to development dependencies; it isn't needed at runtime.
- The server reports its real package version to MCP clients instead of a fixed 1.0.0.

## 1.0.0

- First version (not published to npm): MCP server for repository search, reads, reversible edits, Git and approved validation commands over stdio or OAuth-protected HTTP.
