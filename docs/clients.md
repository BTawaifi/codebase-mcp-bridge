# Connecting clients

The bridge speaks MCP over **stdio** (local clients) and **Streamable HTTP** (anything that needs a network endpoint, with OAuth).

## Stdio: Codex, Cursor, Antigravity and other local agents

```json
{
  "mcpServers": {
    "codebase-mcp-bridge": {
      "command": "node",
      "args": ["dist/stdio.js"]
    }
  }
}
```

Two helpers write these entries for you. Both set `BRIDGE_REPO_ROOT` to this checkout.

| Command | Clients | Notes |
|---|---|---|
| `npm run mcp:install` / `mcp:uninstall` | Cursor (`~/.cursor/mcp.json`) | Windows, macOS and Linux paths; other servers and settings in that file are preserved |
| `npm run mcp:sync` (`scripts/sync-mcp-clients.js`) | Antigravity CLI, Codex (`~/.codex/config.toml`) | Starts the built stdio server, reads its live tool list, writes per-tool schemas for Antigravity, and copies [`mcp-instructions.md`](mcp-instructions.md) as its tool-selection guidance. Run `npm run build` first. |

## HTTP + OAuth: ChatGPT developer-mode connector and remote clients

Prefer stdio for clients running on the same machine. An HTTPS tunnel exposes your bridge outside the machine: apply the [HTTP safety checklist](#http-safety) **before** starting one.

1. Expose the local endpoint `http://127.0.0.1:3030/mcp` through an HTTPS tunnel. On Windows, `scripts/start-all.ps1` does all of steps 1–3 with a Cloudflare quick tunnel. It starts the tunnel, reads the public URL, starts the bridge, waits for `/health`, then optionally registers the OAuth client. Ctrl+C stops both. It needs `cloudflared` on PATH or `CLOUDFLARED_PATH`.
2. Start the bridge with the public URL as the OAuth issuer:

   ```powershell
   $env:BRIDGE_PUBLIC_URL="https://your-tunnel.example.com"
   npm run dev
   ```

3. Point the client at `https://your-tunnel.example.com/mcp`.

The bridge publishes OAuth authorization-server and protected-resource metadata, and supports:
- dynamic client registration;
- authorization-code exchange;
- refresh tokens;
- bearer-token MCP calls.

Registration requires `BRIDGE_OAUTH_SETUP_SECRET` whenever `BRIDGE_PUBLIC_URL` is not local; without it the HTTP server refuses to start, because authorization is approved without a consent screen. For a pre-registered client:

```powershell
$env:BRIDGE_OAUTH_SETUP_SECRET="choose-a-long-random-secret"
$env:BRIDGE_REQUIRE_CLIENT_SECRET="true"
npm run chatgpt:register -- -CallbackUrl "https://chatgpt.com/connector/oauth/YOUR_CALLBACK_ID"
```

The script prints the connector URL, client id and secret, authorization and token URLs, resource and scopes to paste into ChatGPT's advanced OAuth settings. Use `client_secret_post` when client secrets are required. `-CallbackUrl` accepts the full callback URL or just the ID ChatGPT shows.

To check a running setup, `scripts/test-bridge.ps1` calls `/health` locally and on the public URL, plus both OAuth discovery documents. `scripts/start-bridge.ps1` loads `.env` and starts the bridge without a tunnel. All scripts read `.env` from the repository root by default (`-EnvPath` overrides it).

### HTTP safety

Use an HTTPS tunnel only for a client you control, with the exact public origin set as `BRIDGE_PUBLIC_URL`. Before starting it, set a strong random `BRIDGE_OAUTH_SETUP_SECRET` and `BRIDGE_SECURITY_STRICT=true`; leave `BRIDGE_REQUIRE_CLIENT_SECRET=true`, `BRIDGE_ALLOW_UNAUTHENTICATED_LOCAL=false`, and both high-risk flags off. Keep secrets out of command logs, source control, and shared screenshots. Request only the scopes you need and stop the tunnel when done. Do not rely on an OAuth scope to isolate tenants or on validation to sandbox repository code.

OAuth scopes and the high-risk gate are separate controls:
- `BRIDGE_ALLOW_UNAUTHENTICATED_LOCAL=true` skips OAuth for local HTTP use, but does **not** unlock high-risk tools.
- `git.push` and `command.run` stay blocked over HTTP unless `BRIDGE_ALLOW_HIGH_RISK_HTTP=true`.
- `command.run` additionally needs `BRIDGE_ENABLE_COMMAND_RUN=true`.

## Working in more than one repository

Tools default to the repository the bridge was started in. Extra repositories are trusted by the operator outside MCP; the model can't widen its own access:

```powershell
npm run workspace -- trust "C:\path\to\repo" my-repo
```

Clients then discover ids with `workspace.list` and pass `workspaceId` to code, Git and validation tools.
