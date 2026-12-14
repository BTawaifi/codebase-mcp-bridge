import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createBridgeServer, createBridgeServices } from "../src/createBridgeServer.js";
import { RepoService } from "../src/services/repo.js";
import { WorkspaceService } from "../src/services/workspaces.js";
import { registeredTool } from "./helpers/mcp.js";

test("mixed search batches share by glob and preserve sibling errors and order", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "bridge-search-groups-"));
  const stateRoot = await fs.mkdtemp(path.join(os.tmpdir(), "bridge-search-groups-state-"));
  t.after(async () => {
    const temp = await fs.realpath(os.tmpdir());
    for (const dir of [root, stateRoot]) {
      const resolved = await fs.realpath(dir);
      assert.equal(path.dirname(resolved), temp);
      assert.match(path.basename(resolved), /^bridge-search-groups-(state-)?[a-zA-Z0-9]+$/);
      await fs.rm(resolved, { recursive: true, force: true });
    }
  });
  const workspaces = new WorkspaceService(stateRoot);
  await workspaces.trustWorkspace({ id: "repo", path: root });
  const grouped = new Map<string | undefined, string[]>();
  const singles: string[] = [];
  t.mock.method(RepoService.prototype, "searchLiteralBatch", async (
    queries: Array<{ query: string }>, glob?: string,
  ) => {
    grouped.set(glob, queries.map(({ query }) => query));
    if (glob === "*.md") return undefined;
    return queries.map(({ query }) => ({
      query, truncated: true, matches: [],
    }));
  });
  t.mock.method(RepoService.prototype, "searchStructured", async (query: string) => {
    singles.push(query);
    if (query === "invalid") throw new Error("invalid pattern");
    return JSON.stringify({ query, matches: [] });
  });
  t.mock.method(RepoService.prototype, "findFiles", async () => JSON.stringify({ files: [] }));

  const server = createBridgeServer(createBridgeServices(root, workspaces));
  const queries = [
    { query: "alpha", glob: "*.ts" },
    { query: "without glob 1" },
    { query: "invalid", isRegex: true },
    { query: "first fallback", glob: "*.md" },
    { query: "*.txt", mode: "files" },
    { query: "beta", glob: "*.ts" },
    { query: "second fallback", glob: "*.md" },
    { query: "without glob 2" },
  ];
  const response = await registeredTool(server, "code.search")({
    workspaceId: "repo", queries,
  }) as unknown as { content: Array<{ text: string }>; isError?: boolean };
  assert.equal(response.isError, undefined);
  const { results } = JSON.parse(response.content[0].text);
  assert.deepEqual(results.map(({ query }: { query: string }) => query), queries.map(({ query }) => query));
  assert.deepEqual(grouped.get("*.ts"), ["alpha", "beta"]);
  assert.deepEqual(grouped.get("*.md"), ["first fallback", "second fallback"]);
  assert.deepEqual(grouped.get(undefined), ["without glob 1", "without glob 2"]);
  assert.deepEqual(singles.sort(), ["first fallback", "invalid", "second fallback"]);
  assert.equal(results[0].truncated, true);
  assert.equal(results[2].error, "invalid pattern");
  assert.equal(results[4].mode, "files");
});

test("identical regex searches run once, retain their slots, and expire after a call", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "bridge-duplicate-query-"));
  const stateRoot = await fs.mkdtemp(path.join(os.tmpdir(), "bridge-duplicate-query-state-"));
  t.after(async () => {
    for (const dir of [root, stateRoot]) await fs.rm(dir, {recursive: true, force: true});
  });
  const workspaces = new WorkspaceService(stateRoot);
  await workspaces.trustWorkspace({ id: "repo", path: root });
  let calls = 0;
  t.mock.method(RepoService.prototype, "searchStructured", async (query: string) => {
    calls++;
    return JSON.stringify({query, matches: [], truncated: false});
  });
  const server = createBridgeServer(createBridgeServices(root, workspaces));
  const tool = registeredTool(server, "code.search");
  const query = {query: "needle", isRegex: true, maxMatches: 2};
  const queries = [query, {...query, maxMatches: 3}, {...query}, {...query, contextLines: 1}];
  for (let turn=1; turn<=2; turn++) {
    const response = await tool({workspaceId: "repo", queries}) as unknown as {content: Array<{text: string}>};
    const {results} = JSON.parse(response.content[0].text);
    assert.equal(results.length, 4);
    assert.deepEqual(results[0], results[2]);
    assert.equal(calls, turn * 3);
  }
});
