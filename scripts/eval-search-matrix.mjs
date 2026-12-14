import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const { values } = parseArgs({ options: {
  baseline: { type: "string" }, candidate: { type: "string", default: "dist/stdio.js" },
  pairs: { type: "string", default: "60" },
} });
assert.ok(values.baseline, "Pass --baseline <frozen stdio.js>");
const servers = [values.baseline, values.candidate].map((file) => path.resolve(file));
for (const file of servers) await fs.access(file);
const pairs = Number(values.pairs);
assert.ok(Number.isSafeInteger(pairs) && pairs >= 20 && pairs % 2 === 0, "Use an even pair count >=20");

function percentile(values, p) {
  return +[...values].sort((a, b) => a - b)[Math.ceil(p * values.length) - 1].toFixed(2);
}

const report = { platform: process.platform, node: process.version, pairs, warmupPairs: 8, fixtures: [] };
for (const count of [120, 3000]) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "mcp-search-matrix-"));
  const clients = [];
  try {
    const names = Array.from({ length: count }, (_, i) => "module-" + String(i).padStart(5, "0") + ".txt");
    for (let first = 0; first < count; first += 32) {
      await Promise.all(names.slice(first, first + 32).map((name, j) => {
        const i = first + j;
        const payload = Array.from({ length: count === 120 ? 6 : 48 }, (_, k) => "module " + i + " read line " + k).join("\n");
        return fs.writeFile(path.join(root, name), payload + "\nsymbol_" + names[i] + "\n");
      }));
    }
    for (const server of servers) {
      const client = new Client({ name: "search-matrix", version: "1.0.0" });
      clients.push(client);
      await client.connect(new StdioClientTransport({ command: process.execPath, args: [server], cwd: root,
        env: { HOME: root, USERPROFILE: root, BRIDGE_REPO_ROOT: root, BRIDGE_ENABLE_COMMAND_RUN: "false" } }));
    }
    const query = (i, glob = "module-*.txt") => ({ query: "symbol_" + (names[i] ?? "not-present"), glob });
    for (const [id, queries, expected] of [
      ["sparse-matches", [query(12), query(63), query(98)], [[names[12]], [names[63]], [names[98]]]],
      ["all-miss", [query(-1), { ...query(-1), query: "placeholder-no-hit" }], [[], []]],
      ["no-glob", [12, 63, 98, 99, 101, 115].map((i) => ({ query: query(i).query })), [12, 63, 98, 99, 101, 115].map((i) => [names[i]])],
      ["mixed-glob", [query(12), query(63, names[63]), query(98), query(99), query(101), query(115)], [12, 63, 98, 99, 101, 115].map((i) => [names[i]])],
    ]) {
      const samples = [[], []], sizes = [[], []], ratios = [];
      for (let i = -8; i < pairs; i++) {
        const order = i % 2 === 0 ? [0, 1] : [1, 0];
        const times = [], results = [];
        for (const index of order) {
          const start = performance.now();
          const result = await clients[index].callTool({ name: "code.search", arguments: { queries } }, undefined, { timeout: 15_000 });
          times[index] = performance.now() - start;
          assert.ok(!result.isError, "Search failed: " + result.content[0]?.text);
          results[index] = JSON.parse(result.content[0].text);
          assert.deepEqual(results[index].results.map((row) => row.matches.map((match) => match.path)), expected);
          if (i >= 0) {
            samples[index].push(times[index]);
            sizes[index].push(Buffer.byteLength(JSON.stringify(result), "utf8"));
          }
        }
        assert.deepEqual(results[0], results[1], "Search contract changed: " + id);
        if (i >= 0) ratios.push(100 * (1 - times[1] / times[0]));
      }
      const [baseline, candidate] = samples.map((ms, i) => ({
        p50Ms: percentile(ms, 0.5), p95Ms: percentile(ms, 0.95), medianResultBytes: percentile(sizes[i], 0.5),
      }));
      report.fixtures.push({ files: count, id, baseline, candidate, medianPairedImprovementPercent: percentile(ratios, 0.5) });
    }
  } finally {
    await Promise.allSettled(clients.map((client) => client.close()));
    const [resolved, temp] = await Promise.all([fs.realpath(root), fs.realpath(os.tmpdir())]);
    assert.equal(path.dirname(resolved), temp);
    assert.match(path.basename(resolved), /^mcp-search-matrix-[a-zA-Z0-9]+$/);
    await fs.rm(resolved, { recursive: true, force: true });
  }
}
console.log(JSON.stringify(report, null, 2));
