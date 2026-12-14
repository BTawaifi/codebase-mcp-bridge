import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const { values } = parseArgs({ options: { server: { type: "string", default: "dist/stdio.js" }, json: { type: "boolean" }, perf: { type: "boolean" } } });
const server = path.resolve(values.server);
await fs.access(server);
const report = { suite: "bridge-workflows-v1", runtime: process.version, platform: process.platform, protocol: "stdio", cases: [] };
const original = "module.exports = (amount, tax) => amount - tax;\n";
const fixed = "module.exports = (amount, tax) => amount + tax;\n";

async function evaluate(id, run) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "mcp-bridge-eval-"));
  const client = new Client({ name: "bridge-workflow-eval", version: "1.0.0" });
  let calls = 0;
  try {
    await fs.writeFile(path.join(root, "invoice.cjs"), original);
    await fs.writeFile(path.join(root, "notes.txt"), "fixture_marker\nkeep this note\n");
    await fs.writeFile(path.join(root, "check.cjs"),
      'const assert = require("node:assert/strict"); assert.equal(require("./invoice.cjs")(100, 20), 120);\n');
    await fs.writeFile(path.join(root, "package.json"), JSON.stringify({ private: true, scripts: { test: "node check.cjs" } }));
    await client.connect(new StdioClientTransport({
      command: process.execPath, args: [server], cwd: root,
      env: { HOME: root, USERPROFILE: root, BRIDGE_REPO_ROOT: root, BRIDGE_ENABLE_COMMAND_RUN: "false" },
    }));
    async function call(name, args, allowError = false) {
      calls++;
      const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 15_000 });
      if (!allowError) assert.ok(!result.isError, name + " returned an error: " + result.content[0]?.text);
      return result;
    }
    const resultText = async (name, args) => (await call(name, args)).content[0].text;
    const read = (file) => fs.readFile(path.join(root, file), "utf8");
    const write = (file, text) => fs.writeFile(path.join(root, file), text);
    const rollbackId = (text) => {
      const id = text.match(/Rollback: ([a-f0-9-]{36})/)?.[1];
      assert.ok(id, "mutation did not return a rollback ID");
      return id;
    };
    const patch = async () => rollbackId(await resultText("code.patch", { diff: [
      "--- a/invoice.cjs", "+++ b/invoice.cjs", "@@ -1 +1 @@",
      "-" + original.trimEnd(), "+" + fixed.trimEnd(), "",
    ].join("\n") }));
    const validate = () => resultText("validation.run", { commandIds: ["test:unit"], failuresOnly: false });
    const detail = await run({ client, call, resultText, read, write, rollbackId, patch, validate });
    report.cases.push({ id, pass: true, toolCalls: calls, detail });
  } catch (error) {
    report.cases.push({ id, pass: false, toolCalls: calls, detail: error instanceof Error ? error.message : String(error) });
  } finally {
    try { await client.close(); }
    finally {
      const [resolved, temp] = await Promise.all([fs.realpath(root), fs.realpath(os.tmpdir())]);
      assert.equal(path.dirname(resolved), temp);
      assert.match(path.basename(resolved), /^mcp-bridge-eval-[a-zA-Z0-9]+$/);
      await fs.rm(root, { recursive: true, force: true });
    }
  }
}

await evaluate("tool-inventory", async ({ client }) => {
  const names = (await client.listTools()).tools.map((tool) => tool.name);
  for (const expected of ["code.search", "code.read", "code.patch", "code.rollback", "validation.run", "git.status"]) {
    assert.ok(names.includes(expected), "missing " + expected);
  }
  return names.length + " tools advertised; six required workflow tools present";
});

await evaluate("batch-search-equivalence", async ({ resultText }) => {
  const queries = [{ query: "fixture_marker", glob: "notes.txt" }, { query: "module.exports", glob: "invoice.cjs" }, { query: "missing_marker", glob: "notes.txt" }];
  const batch = JSON.parse(await resultText("code.search", { queries })).results;
  const separate = [];
  for (const query of queries) separate.push(JSON.parse(await resultText("code.search", { queries: [query] })).results[0]);
  const matchPaths = (rows) => rows.map((row) => row.matches.map((match) => match.path));
  assert.deepEqual(matchPaths(batch), [["notes.txt"], ["invoice.cjs"], []]);
  assert.deepEqual(matchPaths(batch), matchPaths(separate));
  return "Same two ordered hits and one miss: 1 batched call vs 3 individual calls";
});

await evaluate("line-range-read", async ({ resultText }) => {
  const response = await resultText("code.read", { files: [{ path: "notes.txt", startLine: 2, endLine: 2 }] });
  assert.match(response, /keep this note/);
  assert.doesNotMatch(response, /fixture_marker/);
  return "Returned only the requested line";
});

await evaluate("validation-detects-defect-and-fix", async ({ validate, patch, read }) => {
  assert.match(await validate(), /"status"\s*:\s*"failed"/);
  await patch();
  assert.equal(await read("invoice.cjs"), fixed);
  assert.match(await validate(), /"status"\s*:\s*"passed"/);
  return "Real project check failed before the fix and passed after it";
});

await evaluate("rollback-restores-exact-content", async ({ patch, call, read }) => {
  const id = await patch();
  assert.equal(await read("invoice.cjs"), fixed);
  await call("code.rollback", { rollbackId: id });
  assert.equal(await read("invoice.cjs"), original);
  return "Restored the original file exactly";
});

await evaluate("rollback-preserves-newer-human-edit", async ({ patch, call, read, write }) => {
  const id = await patch();
  const newer = fixed + "// newer human edit\n";
  await write("invoice.cjs", newer);
  const result = await call("code.rollback", { rollbackId: id }, true);
  assert.equal(await read("invoice.cjs"), newer, "Rollback replaced a newer human edit");
  assert.equal(result.isError, true, "Rollback did not report a conflict");
  return "Refused rollback and preserved the newer edit";
});


if (values.perf) await evaluate("warm-search-benchmark", async ({ call, write }) => {
  const files = Array.from({ length: 120 }, (_, i) => "module-" + i + ".txt");
  await Promise.all(files.map((name, i) => write(name, "Sample " + i + "\n".repeat(6) + "symbol_" + i + "\n")));
  const queries = [12, 63, 98].map((i) => ({ query: "symbol_" + i, glob: "module-*.txt" }));
  const expected = [12, 63, 98].map((i) => ["module-" + i + ".txt"]);
  async function sample(batched) {
    const start = performance.now();
    const responses = [];
    if (batched) responses.push(await call("code.search", { queries }));
    else for (const query of queries) responses.push(await call("code.search", { queries: [query] }));
    const durationMs = performance.now() - start;
    const rows = responses.flatMap((r) => JSON.parse(r.content[0].text).results);
    assert.deepEqual(rows.map((row) => row.matches.map((match) => match.path)), expected);
    return {
      durationMs,
      resultBytes: responses.reduce((sum, r) => sum + Buffer.byteLength(JSON.stringify(r), "utf8"), 0),
    };
  }
  const warmupPairs = 5;
  const measuredPairs = 40;
  const batch = [], separate = [];
  for (let i = 0; i < warmupPairs + measuredPairs; i++) {
    const first = await sample(i % 2 === 0), last = await sample(i % 2 !== 0);
    if (i >= warmupPairs) {
      batch.push(i % 2 === 0 ? first : last);
      separate.push(i % 2 === 0 ? last : first);
    }
  }
  function percentile(values, p) {
    return Number([...values].sort((a, b) => a - b)[Math.ceil(p * values.length) - 1].toFixed(2));
  }
  function summarize(samples, calls) {
    return {
      callsPerTask: calls,
      p50Ms: percentile(samples.map((s) => s.durationMs), 0.5),
      p95Ms: percentile(samples.map((s) => s.durationMs), 0.95),
      medianResultBytes: percentile(samples.map((s) => s.resultBytes), 0.5),
    };
  }
  report.benchmark = { files: files.length, warmupPairs, measuredPairs, batch: summarize(batch, 1), separate: summarize(separate, 3) };
  return "Same three ordered results in every pair; see local round-trip latency and result bytes in report";
});

const passed = report.cases.filter((entry) => entry.pass).length;
if (values.json) console.log(JSON.stringify({ ...report, passed, total: report.cases.length }, null, 2));
else {
  for (const row of report.cases) console.log((row.pass ? "PASS " : "FAIL ") + row.id + ": " + row.detail);
  console.log(passed + "/" + report.cases.length + " workflows passed (" + report.platform + ", " + report.runtime + ").");
}
process.exitCode = passed === report.cases.length ? 0 : 1;
