import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

test("credential-free stdio client can search, read, edit, validate and undo in a disposable workspace", { timeout: 30_000 }, async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "bridge-stdio-contract-"));
  const src = path.join(root, "note.txt");
  const original = "fixture needle\n";
  const client = new Client({ name: "stdio-contract", version: "1.0.0" });
  try {
    await fs.writeFile(src, original);
    await fs.writeFile(path.join(root, "package.json"), JSON.stringify({
      private: true,
      scripts: { test: "node check.cjs" },
    }));
    await fs.writeFile(path.join(root, "check.cjs"),
      'if (require("node:fs").readFileSync("note.txt", "utf8") !== "edited fixture\\n") process.exit(1);\n');
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: ["--import", import.meta.resolve("tsx"), path.resolve("src", "stdio.ts")],
      cwd: root,
      env: {
        HOME: root,
        USERPROFILE: root,
        BRIDGE_REPO_ROOT: root,
        BRIDGE_ENABLE_COMMAND_RUN: "false",
      },
    }));
    const { tools } = await client.listTools();
    assert.equal(tools.length, 16);
    async function call(name: string, args: Record<string, unknown>): Promise<string> {
      const result = await client.callTool({ name, arguments: args });
      assert.notEqual(result.isError, true, JSON.stringify(result.content));
      const content = result.content as Array<{ type: string; text?: string }>;
      assert.equal(content[0]?.type, "text");
      assert.ok(content[0]?.text);
      return content[0].text;
    }
    const matches = JSON.parse(await call("code.search", {
      queries: [{ query: "fixture needle", glob: "note.txt" }],
    }));
    assert.equal(matches.results[0].matches[0].path, "note.txt");
    const files = [{ path: "note.txt" }];
    const priorRead = JSON.parse(await call("code.read", { files }));
    assert.equal(priorRead.files[0].content, original);
    assert.deepEqual(JSON.parse(await call("code.read", { files, compact: true })), priorRead);
    assert.equal(await call("code.read", { files, textOnly: true }), original);
    const missing = await client.callTool({
      name: "code.read", arguments: { files: [{ path: "missing.txt" }], textOnly: true },
    });
    assert.equal(missing.isError, true);
    const discovery = JSON.parse(await call("code.search", {
      queries: [{ mode: "files", query: "note.txt", pathsOnly: true }], compact: true,
    }));
    assert.deepEqual(discovery.results[0].files, ["note.txt"]);
    assert.equal(discovery.results[0].nextOffset, null);
    const edit = await call("code.write", { path: "note.txt", content: "edited fixture\n" });
    const rollbackId = edit.match(/Rollback: ([a-f0-9-]+)/)?.[1];
    assert.ok(rollbackId);
    const verdict = await call("validation.run", {
      commandIds: ["test:unit"], failuresOnly: false,
    });
    assert.match(verdict, /"status"\s*:\s*"passed"/);
    await call("code.rollback", { rollbackId });
    assert.equal(await fs.readFile(src, "utf8"), original);
  } finally {
    await client.close();
    const [resolvedRoot, resolvedTemp] = await Promise.all([fs.realpath(root), fs.realpath(os.tmpdir())]);
    assert.equal(path.dirname(resolvedRoot), resolvedTemp);
    assert.match(path.basename(resolvedRoot), /^bridge-stdio-contract-[a-zA-Z0-9]+$/);
    await fs.rm(root, { recursive: true, force: true });
  }
});
