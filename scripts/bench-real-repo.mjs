// Compare a coding agent's lookups on a real open-source repository through the
// Bridge against the same lookups through plain shell tools.
//
//   npm run build
//   node scripts/bench-real-repo.mjs [--repo <checkout>] [--runs 15] [--out file.json]
//
// Without --repo it clones Hono v4.6.0 (pinned) into a temporary folder. The
// script only reads the checkout: it never runs the repository's code.
//
// Each run answers the same six "where is X?" questions and then reads the
// first hit of each, the way an agent orients itself in an unfamiliar repo:
//   shell arm  - one `rg -n -F` per question, then one `sed -n` per range read
//   bridge arms - one batched code.search (JSON, or grep-style lines), then
//                 one batched code.read
// It reports tool calls, response bytes the model would have to read and wall
// time. Bytes are text bytes, not model tokens.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const PINNED = { url: "https://github.com/honojs/hono", tag: "v4.6.0", name: "honojs/hono" };
const QUESTIONS = ["class Hono", "getPath", "HTTPException", "setCookie", "compose(", "validator("];
const READ_CONTEXT = 12;

const { values } = parseArgs({ options: {
  repo: { type: "string" },
  runs: { type: "string", default: "15" },
  out: { type: "string" },
  server: { type: "string", default: "dist/stdio.js" },
} });
const runs = Number(values.runs);
assert.ok(Number.isSafeInteger(runs) && runs >= 3, "--runs must be an integer >= 3");
const server = path.resolve(values.server);

let root = values.repo ? path.resolve(values.repo) : null;
let cloned = null;
if (!root) {
  cloned = await fs.mkdtemp(path.join(os.tmpdir(), "bridge-real-repo-"));
  root = path.join(cloned, "repo");
  execFileSync("git", ["-c", "advice.detachedHead=false", "clone", "--quiet", "--depth", "1", "--branch", PINNED.tag, PINNED.url, root], { stdio: "inherit" });
}
const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
const bytes = (text) => Buffer.byteLength(text, "utf8");
// Both arms read the same place: the first match in path order, then line order.
const firstOf = (hits) => [...hits].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line))[0];
const parseGrepLine = (line) => { const m = /^(.*?):(\d+):/.exec(line); return m ? { path: m[1], line: Number(m[2]) } : null; };
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return +s[Math.floor(s.length / 2)].toFixed(1); };

function shellArm() {
  let calls = 0, outBytes = 0;
  const firstHits = [];
  const matchCounts = [];
  for (const query of QUESTIONS) {
    const result = spawnSync("rg", ["-n", "-F", "--no-heading", "--sort", "path", query], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    calls++; outBytes += bytes(result.stdout);
    const hits = result.stdout.split("\n").map(parseGrepLine).filter(Boolean);
    matchCounts.push(hits.length);
    firstHits.push(firstOf(hits));
  }
  for (const hit of firstHits) {
    const start = Math.max(1, hit.line - 2);
    const result = spawnSync("sed", ["-n", `${start},${start + READ_CONTEXT}p`, hit.path], { cwd: root, encoding: "utf8" });
    calls++; outBytes += bytes(result.stdout);
  }
  return { calls, outBytes, matchCounts, firstHits };
}

async function bridgeArm(client, format) {
  let calls = 0, outBytes = 0;
  const search = await client.callTool({ name: "code.search", arguments: {
    compact: true,
    ...(format === "lines" ? { format: "lines" } : {}),
    queries: QUESTIONS.map((query) => ({ query })),
  } }, undefined, { timeout: 30_000 });
  calls++;
  assert.ok(!search.isError, search.content[0]?.text);
  const searchText = search.content[0].text;
  outBytes += bytes(searchText);
  let perQuery;
  if (format === "lines") {
    perQuery = searchText.split(/^# .*$/m).slice(1).map((block) => block.split("\n").map(parseGrepLine).filter(Boolean));
  } else {
    perQuery = JSON.parse(searchText).results.map((row) => row.matches.map((m) => ({ path: m.path, line: m.line })));
  }
  const matchCounts = perQuery.map((hits) => hits.length);
  const firstHits = perQuery.map(firstOf);
  const read = await client.callTool({ name: "code.read", arguments: {
    compact: true,
    files: firstHits.map((hit) => {
      const start = Math.max(1, hit.line - 2);
      return { path: hit.path, startLine: start, endLine: start + READ_CONTEXT };
    }),
  } }, undefined, { timeout: 30_000 });
  calls++;
  assert.ok(!read.isError, read.content[0]?.text);
  outBytes += bytes(read.content[0].text);
  return { calls, outBytes, matchCounts, firstHits };
}

const client = new Client({ name: "bench-real-repo", version: "1.0.0" });
await client.connect(new StdioClientTransport({
  command: process.execPath, args: [server], cwd: root, stderr: "ignore",
  env: { PATH: process.env.PATH ?? "", HOME: root, USERPROFILE: root, BRIDGE_REPO_ROOT: root, BRIDGE_ENABLE_COMMAND_RUN: "false" },
}));

try {
  const arms = ["shell", "bridgeJson", "bridgeLines"];
  const timings = Object.fromEntries(arms.map((arm) => [arm, []]));
  const last = {};
  for (let i = -2; i < runs; i++) {
    // Rotate the order so no arm always runs first with a cold cache.
    const order = arms.map((_, k) => arms[(k + i + 2) % arms.length]);
    for (const arm of order) {
      const start = performance.now();
      const result = arm === "shell" ? shellArm() : await bridgeArm(client, arm === "bridgeLines" ? "lines" : "json");
      const ms = performance.now() - start;
      if (i >= 0) timings[arm].push(ms);
      last[arm] = result;
    }
  }
  const summary = (arm) => ({ toolCalls: last[arm].calls, responseBytes: last[arm].outBytes, medianMs: median(timings[arm]), matchesReturned: last[arm].matchCounts });
  const files = execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8" }).split("\n").filter(Boolean).length;
  const report = {
    repository: values.repo ? root : `${PINNED.name}@${PINNED.tag}`,
    commit,
    trackedFiles: files,
    platform: `${process.platform} ${process.version}`,
    runs,
    questions: QUESTIONS,
    shell: summary("shell"),
    bridgeJson: summary("bridgeJson"),
    bridgeLines: summary("bridgeLines"),
    sameFirstHits: arms.every((arm) => JSON.stringify(last[arm].firstHits) === JSON.stringify(last.shell.firstHits)),
    notes: [
      "Shell timings include starting one rg or sed process per call; Bridge timings use a warm MCP server and include JSON-RPC over stdio.",
      "Bytes are tool output text the model would read, not billed model tokens.",
      "Bridge search results are bounded per query; compare matchesReturned before reading anything into the byte totals.",
    ],
  };
  console.log(JSON.stringify(report, null, 2));
  if (values.out) await fs.writeFile(path.resolve(values.out), JSON.stringify(report, null, 2) + "\n");
} finally {
  await client.close();
  if (cloned) await fs.rm(cloned, { recursive: true, force: true });
}
