import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { RepoService } from "../src/services/repo.js";
import { resolveRipgrepPath } from "../src/services/ripgrep.js";
import { SecurityService } from "../src/services/security.js";

test("shared ripgrep literal batches preserve columns, caps, redaction and fresh content", async (t) => {
  if (process.env.RIPGREP_CONFIG_PATH) return t.skip("custom ripgrep config intentionally uses the fallback");
  try {
    execFileSync(resolveRipgrepPath(), ["--version"], { timeout: 3_000, windowsHide: true });
  } catch {
    return t.skip("ripgrep is not installed");
  }
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "bridge-shared-rg-"));
  try {
    const safe = path.join(root, "sample.txt");
    await fs.writeFile(safe, "\u00e9 alphabet alpha\nalpha only\n");
    const fakeSecret = ["sk", "abcdefghijklmnopqrstuvwxyz123456"].join("-");
    await fs.writeFile(path.join(root, "private.txt"), "alpha " + fakeSecret + "\n");
    const repo = new RepoService(root, new SecurityService(root));
    const queries = [
      { query: "alpha", maxMatches: 1 },
      { query: "alphabet", maxMatches: 10 },
      { query: "no-match", maxMatches: 10 },
    ];
    const shared = await repo.searchLiteralBatch(queries, "*.txt");
    assert.ok(shared, "the optimized path was not used");
    const comparable = ({ matches, skipped, truncated }: { matches: unknown; skipped: unknown; truncated: unknown }) =>
      ({ matches, skipped, truncated });
    for (const [i, query] of queries.entries()) {
      const normal = JSON.parse(await repo.searchStructured(query.query, "*.txt", 0, false, false,
        { textOnly: true, includeAssets: false }, query.maxMatches));
      assert.deepEqual(comparable(shared[i]), comparable(normal));
    }
    assert.equal(shared[0].matches[0].column, 4);
    assert.equal(shared[0].skipped.secretBearing, 1);
    assert.equal(shared[0].truncated, true);
    assert.equal(shared[1].skipped.secretBearing, 0);
    await fs.writeFile(safe, "no-match now appears\n");
    const later = await repo.searchLiteralBatch(queries, "*.txt");
    assert.equal(later?.[2].matches[0]?.path, "sample.txt");
    assert.deepEqual(later?.[1].matches, []);
    const allFiles = await repo.searchLiteralBatch(queries);
    assert.equal(allFiles?.[2].matches[0]?.path, "sample.txt");
    await fs.writeFile(path.join(root, ".gitignore"), "sample.txt\n");
    const ignored = await repo.searchLiteralBatch(queries);
    assert.ok(ignored);
    assert.deepEqual(ignored[2].matches, []);
    assert.equal(await repo.searchLiteralBatch([{ query: "multi\nline", maxMatches: 1 }, queries[1]], "*.txt"), undefined);
  } finally {
    const [resolved, temp] = await Promise.all([fs.realpath(root), fs.realpath(os.tmpdir())]);
    assert.equal(path.dirname(resolved), temp);
    assert.match(path.basename(resolved), /^bridge-shared-rg-[a-zA-Z0-9]+$/);
    await fs.rm(resolved, { recursive: true, force: true });
  }
});
