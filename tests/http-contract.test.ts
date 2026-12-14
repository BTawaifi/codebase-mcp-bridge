import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";

test("loopback HTTP discovery, OAuth lifecycle, and MCP permissions", { timeout: 25_000 }, async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "bridge-http-"));
  const portProbe = net.createServer().listen(0, "127.0.0.1");
  await once(portProbe, "listening");
  const address = portProbe.address();
  assert.ok(address && typeof address === "object");
  await new Promise<void>((resolve, reject) => portProbe.close((error) => error ? reject(error) : resolve()));
  const origin = "http://127.0.0.1:" + address.port;
  const mcpUrl = origin + "/mcp";
  const setupSecret = "synthetic-test-setup-secret";
  const child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
    env: {
      ...process.env,
      PORT: String(address.port),
      BRIDGE_PUBLIC_URL: origin,
      BRIDGE_REPO_ROOT: root,
      BRIDGE_SECURITY_STRICT: "true",
      BRIDGE_REQUIRE_CLIENT_SECRET: "true",
      BRIDGE_ALLOW_UNAUTHENTICATED_LOCAL: "false",
      BRIDGE_ALLOW_HIGH_RISK_HTTP: "false",
      BRIDGE_OAUTH_SETUP_SECRET: setupSecret,
    },
    stdio: ["ignore", "ignore", "pipe"],
    windowsHide: true,
  });
  let stderr = "";
  child.stderr?.setEncoding("utf8").on("data", (s) => { stderr = (stderr + s).slice(-4_000); });
  const exited = once(child, "close");
  const request = (pathname: string, init: RequestInit = {}) =>
    fetch(origin + pathname, { signal: AbortSignal.timeout(2_000), ...init });
  const post = (pathname: string, body: object, headers: Record<string, string> = {}) =>
    request(pathname, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  try {
    let health: Response | undefined;
    for (let attempt = 0; attempt < 100; attempt++) {
      assert.equal(child.exitCode, null, stderr);
      try { health = await request("/health"); } catch { /* still starting */ }
      if (health?.ok) break;
      await new Promise((resolve) => setTimeout(resolve, 75));
    }
    assert.ok(health?.ok, stderr || "Loopback endpoint did not start");
    assert.equal((await health.json()).auth, "oauth");
    const meta = await request("/.well-known/oauth-authorization-server");
    assert.equal(meta.status, 200);
    const metadata = await meta.json();
    assert.equal(metadata.token_endpoint, origin + "/token");
    assert.ok(metadata.code_challenge_methods_supported.includes("S256"));
    const resource = await request("/.well-known/oauth-protected-resource/mcp");
    assert.equal(resource.status, 200);
    assert.equal((await resource.json()).resource, mcpUrl);

    const redirectUri = origin + "/test-callback";
    const registration = await post("/register", { redirect_uris: [redirectUri] }, { "x-bridge-setup-secret": setupSecret });
    assert.equal(registration.status, 201);
    const { client_id, client_secret } = await registration.json();
    assert.ok(client_id && client_secret);

    async function authorize(scope: string) {
      const verifier = "synthetic-verifier-with-at-least-forty-three-valid-chars";
      const query = new URLSearchParams({
        client_id, redirect_uri: redirectUri, response_type: "code", scope, state: "test-state",
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
        code_challenge_method: "S256", resource: mcpUrl,
      });
      const response = await request("/authorize?" + query, { redirect: "manual" });
      assert.equal(response.status, 302);
      const location = new URL(response.headers.get("location")!);
      assert.equal(location.origin + location.pathname, redirectUri);
      assert.equal(location.searchParams.get("state"), "test-state");
      const code = location.searchParams.get("code");
      assert.ok(code);
      const token = await post("/token", {
        client_id, client_secret, grant_type: "authorization_code", code, code_verifier: verifier,
        redirect_uri: redirectUri, resource: mcpUrl,
      });
      assert.equal(token.status, 200);
      const value = await token.json();
      assert.ok(value.access_token && value.refresh_token);
      assert.equal(value.scope, scope);
      return value;
    }

    let id = 0;
    const mcp = (token: string | undefined, method: string, params: object = {}) =>
      post("/mcp", { jsonrpc: "2.0", id: ++id, method, params }, {
        accept: "application/json, text/event-stream",
        ...(token ? { authorization: "Bearer " + token } : {}),
      });
    async function responseBody(response: Response) {
      assert.equal(response.status, 200);
      const body = await response.text();
      if (response.headers.get("content-type")?.includes("text/event-stream")) {
        const data = body.match(/^data: (.+)$/m);
        assert.ok(data, body);
        return JSON.parse(data[1]);
      }
      return JSON.parse(body);
    }

    assert.equal((await mcp(undefined, "tools/list")).status, 401);
    const reader = await authorize("mcp:read");
    const writer = await authorize("mcp:read mcp:write");
    const init = await responseBody(await mcp(reader.access_token, "initialize", {
      protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "bridge-contract", version: "1.0.0" },
    }));
    assert.equal(init.result.serverInfo.name, "codebase-mcp-bridge");
    const tools = await responseBody(await mcp(reader.access_token, "tools/list"));
    assert.ok(tools.result.tools.some((tool: { name: string }) => tool.name === "code.read"));
    const filename = "fixture.txt";
    const contents = "first draft\n";
    await fs.writeFile(path.join(root, filename), contents);
    const edit = { name: "code.write", arguments: { path: filename, content: "updated draft\n" } };
    const denied = await mcp(reader.access_token, "tools/call", edit);
    assert.equal(denied.status, 403);
    assert.match(denied.headers.get("www-authenticate") ?? "", /insufficient_scope/);
    assert.equal(await fs.readFile(path.join(root, filename), "utf8"), contents);
    const updated = await responseBody(await mcp(writer.access_token, "tools/call", edit));
    assert.equal(Boolean(updated.result.isError), false);
    assert.equal(await fs.readFile(path.join(root, filename), "utf8"), "updated draft\n");
    const refreshed = await post("/token", {
      client_id, client_secret, grant_type: "refresh_token", refresh_token: reader.refresh_token,
    });
    assert.equal(refreshed.status, 200);
    const read = await responseBody(await mcp((await refreshed.json()).access_token, "tools/call", {
      name: "code.read", arguments: { files: [{ path: filename }] },
    }));
    assert.match(read.result.content[0].text, /updated draft/);
    const revoked = await post("/revoke", { client_id, client_secret, token: writer.access_token });
    assert.equal(revoked.status, 200);
    assert.equal((await mcp(writer.access_token, "tools/list")).status, 401);
  } finally {
    child.kill();
    await exited;
    await fs.rm(root, { recursive: true, force: true });
  }
});
