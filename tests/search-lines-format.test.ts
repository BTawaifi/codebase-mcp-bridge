import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { createBridgeServer, createBridgeServices } from "../src/createBridgeServer.js";
import { WorkspaceService } from "../src/services/workspaces.js";
import { registeredTool } from "./helpers/mcp.js";

async function createServer(prefix: string) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  await fs.mkdir(path.join(root, "src"), { recursive: true });
  await fs.writeFile(path.join(root, "src", "a.ts"), "const one = 1;\nexport function needle() {}\nconst two = 2;\n", "utf8");
  await fs.writeFile(path.join(root, "src", "b.ts"), "needle();\n", "utf8");
  const stateRoot = await fs.mkdtemp(path.join(os.tmpdir(), `${prefix}state-`));
  const workspaces = new WorkspaceService(stateRoot);
  await workspaces.trustWorkspace({ id: "repo", path: root });
  return createBridgeServer(createBridgeServices(root, workspaces));
}

test("lines format reports the same matches as JSON in grep-style text", async () => {
  const search = registeredTool(await createServer("bridge-lines-same-"), "code.search");
  const queries = [{ query: "needle", glob: "src/**" }, { query: "absent-token" }];

  const json = JSON.parse((await search({ queries, compact: true })).content[0].text);
  const lines = (await search({ queries, format: "lines" })).content[0].text.split("\n");

  const fromJson = json.results[0].matches.map((m: { path: string; line: number; text: string }) => `${m.path}:${m.line}:${m.text}`);
  assert.deepEqual(lines, ["# needle", ...fromJson, "# absent-token", "[no matches]"]);
  assert.ok(Buffer.byteLength(lines.join("\n")) < Buffer.byteLength(JSON.stringify(json)));
});

test("lines format keeps context, truncation and file-discovery results", async () => {
  const search = registeredTool(await createServer("bridge-lines-extra-"), "code.search");
  const text = (await search({
    format: "lines",
    queries: [
      { query: "needle", glob: "src/a.ts", contextLines: 1 },
      { query: "needle", maxMatches: 1 },
      { mode: "files", query: "src/**/*.ts", pathsOnly: true },
    ],
  })).content[0].text;

  assert.match(text, /^src\/a\.ts-1-const one = 1;$/m);
  assert.match(text, /^src\/a\.ts:2:export function needle\(\) \{\}$/m);
  assert.match(text, /^src\/a\.ts-3-const two = 2;$/m);
  assert.match(text, /^# needle \[truncated\]$/m);
  assert.match(text, /^# src\/\*\*\/\*\.ts \[files\]\nsrc\/a\.ts\nsrc\/b\.ts$/m);
});
