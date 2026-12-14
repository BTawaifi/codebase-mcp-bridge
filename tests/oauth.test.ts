import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { InMemoryOAuthProvider } from "../src/services/oauth.js";

test("OAuth provider registers clients and verifies access tokens", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "bridge-oauth-test-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const issuer = new URL("http://localhost:3030");
  const provider = new InMemoryOAuthProvider(issuer, root);
  const client = await provider.clientsStore.registerClient?.({
    redirect_uris: ["http://localhost/callback"],
    token_endpoint_auth_method: "client_secret_post",
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    client_name: "test-client"
  });
  assert.ok(client);

  // Use the public provider flow through a minimal redirect response shim.
  let redirected = "";
  await provider.authorize(
    client,
    {
      redirectUri: "http://localhost/callback",
      codeChallenge: "challenge",
      scopes: ["mcp:read"],
      state: "state"
    },
    {
      req: { query: {}, body: {} },
      redirect: (_status: number, url: string) => {
        redirected = url;
      }
    } as never
  );

  const redirectedUrl = new URL(redirected);
  const authCode = redirectedUrl.searchParams.get("code");
  assert.ok(authCode);
  assert.equal(await provider.challengeForAuthorizationCode(client, authCode), "challenge");

  const tokens = await provider.exchangeAuthorizationCode(client, authCode, undefined, "http://localhost/callback");
  assert.equal(tokens.token_type, "Bearer");
  const authInfo = await provider.verifyAccessToken(tokens.access_token);
  assert.equal(authInfo.clientId, client.client_id);
  assert.deepEqual(authInfo.scopes, ["mcp:read"]);

  const resumed = new InMemoryOAuthProvider(issuer, root);
  assert.equal((await resumed.verifyAccessToken(tokens.access_token)).clientId, client.client_id);
  assert.equal((await resumed.clientsStore.getClient(client.client_id))?.client_id, client.client_id);

  await provider.revokeToken?.(client, { token: tokens.access_token });
  const afterRevoke = new InMemoryOAuthProvider(issuer, root);
  await assert.rejects(() => afterRevoke.verifyAccessToken(tokens.access_token), /Invalid access token/);
});
test("OAuth persists concurrent registrations and restricts the state file on POSIX", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "bridge-oauth-concurrency-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const issuer = new URL("http://localhost:3030");
  const provider = new InMemoryOAuthProvider(issuer, root);
  const clients = await Promise.all(Array.from({ length: 12 }, (_, i) =>
    provider.clientsStore.registerClient!({
      redirect_uris: ["http://localhost/callback"],
      client_name: "test-client-" + i
    })));
  const resumed = new InMemoryOAuthProvider(issuer, root);
  for (const client of clients) {
    assert.equal((await resumed.clientsStore.getClient(client.client_id))?.client_id, client.client_id);
  }
  const dir = path.join(root, ".ai-bridge");
  assert.deepEqual(await fs.readdir(dir), ["oauth.json"]);
  if (process.platform !== "win32") {
    assert.equal((await fs.stat(path.join(dir, "oauth.json"))).mode & 0o777, 0o600);
  }
});

test("OAuth refuses corrupted state and preserves the original file", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "bridge-oauth-corrupt-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const dir = path.join(root, ".ai-bridge");
  const state = path.join(dir, "oauth.json");
  await fs.mkdir(dir);
  for (const payload of ["{not valid", '{"clients":[],"accessTokens":[],"refreshTokens":{}}']) {
    await fs.writeFile(state, payload);
    assert.throws(() => new InMemoryOAuthProvider(new URL("http://localhost:3030"), root),
      /Persisted OAuth state is invalid; refusing to overwrite it/);
    assert.equal(await fs.readFile(state, "utf8"), payload);
  }
});
