import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { PatchService } from '../src/services/patches.js';
import { SecurityService } from '../src/services/security.js';

async function createRepo(prefix = 'bridge-patch-service-'): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  await fs.mkdir(path.join(root, 'src'), { recursive: true });
  return root;
}

function service(root: string): PatchService {
  return new PatchService(root, new SecurityService(root));
}

function rollbackId(result: string): string {
  const match = /Rollback: ([0-9a-f-]{36})/i.exec(result);
  assert.ok(match, `expected rollback id in: ${result}`);
  return match[1];
}

test('writeFile creates and restores files through rollback snapshots', async () => {
  const root = await createRepo();
  const patches = service(root);
  const file = path.join(root, 'src', 'created.ts');

  const write = await patches.writeFile('src/created.ts', 'export const value = 1;\n');
  assert.equal(await fs.readFile(file, 'utf8'), 'export const value = 1;\n');

  await patches.rollbackOperation(rollbackId(write));
  await assert.rejects(() => fs.readFile(file, 'utf8'), /ENOENT|no such file/i);
});

test('deletePath deletes one file and rollback restores it', async () => {
  const root = await createRepo();
  const patches = service(root);
  const file = path.join(root, 'src', 'delete-me.ts');
  await fs.writeFile(file, 'keep me\n', 'utf8');

  const deletion = await patches.deletePath('src/delete-me.ts');
  await assert.rejects(() => fs.readFile(file, 'utf8'), /ENOENT|no such file/i);

  await patches.rollbackOperation(rollbackId(deletion));
  assert.equal(await fs.readFile(file, 'utf8'), 'keep me\n');
});

test('deletePath refuses directories and missing files', async () => {
  const root = await createRepo();
  const patches = service(root);

  await assert.rejects(() => patches.deletePath('src'), /Refusing to delete a directory/);
  await assert.rejects(() => patches.deletePath('src/missing.ts'), /Cannot delete missing path/);
});

test('applyUnifiedDiff applies multiple hunks and returns rollback metadata', async () => {
  const root = await createRepo();
  const patches = service(root);
  const file = path.join(root, 'src', 'diff.ts');
  await fs.writeFile(file, [
    'export const one = 1;',
    'export const two = 2;',
    'export const three = 3;',
    'export const four = 4;',
  ].join('\n'), 'utf8');

  const diff = [
    '--- a/src/diff.ts',
    '+++ b/src/diff.ts',
    '@@ -1,2 +1,2 @@',
    '-export const one = 1;',
    '+export const one = 10;',
    ' export const two = 2;',
    '@@ -3,2 +3,3 @@',
    ' export const three = 3;',
    '-export const four = 4;',
    '+export const inserted = true;',
    '+export const four = 40;',
  ].join('\n');

  const result = await patches.applyUnifiedDiff(diff);
  assert.match(result, /Applied unified diff/);
  assert.match(result, /Rollback:/);

  const current = await fs.readFile(file, 'utf8');
  assert.match(current, /one = 10/);
  assert.match(current, /inserted = true/);
  assert.match(current, /four = 40/);
});

test('applyUnifiedDiff restores earlier writes if a later file write fails', async () => {
  const root = await createRepo();
  const patches = service(root);
  const first = path.join(root, 'src', 'first.ts');
  await fs.writeFile(first, 'export const first = 1;\n', 'utf8');

  // Every target passes planning (src/blocker does not exist yet), and the failure
  // only appears in the write phase: once src/blocker is written as a file, creating
  // src/blocker/ as a directory fails on every OS. A pre-existing file at src/blocker
  // is rejected during planning on Linux (ENOTDIR), which never reaches rollback.
  const diff = [
    '--- a/src/first.ts',
    '+++ b/src/first.ts',
    '@@ -1,1 +1,1 @@',
    '-export const first = 1;',
    '+export const first = 2;',
    '--- /dev/null',
    '+++ b/src/blocker',
    '@@ -0,0 +1,1 @@',
    '+not a directory',
    '--- /dev/null',
    '+++ b/src/blocker/new.ts',
    '@@ -0,0 +1,1 @@',
    '+export const newFile = true;',
  ].join('\n');

  await assert.rejects(() => patches.applyUnifiedDiff(diff), /prior writes were restored/);
  assert.equal(await fs.readFile(first, 'utf8'), 'export const first = 1;\n');
  await assert.rejects(() => fs.access(path.join(root, 'src', 'blocker')), { code: 'ENOENT' });
});

test('applyUnifiedDiff rejects duplicate file sections instead of overwriting an earlier section', async () => {
  const root = await createRepo();
  const patches = service(root);
  await fs.writeFile(path.join(root, 'src', 'one.ts'), 'export const value = 1;\n', 'utf8');

  const diff = [
    '--- a/src/one.ts',
    '+++ b/src/one.ts',
    '@@ -1,1 +1,1 @@',
    '-export const value = 1;',
    '+export const value = 2;',
    '--- a/src/one.ts',
    '+++ b/src/one.ts',
    '@@ -1,1 +1,1 @@',
    '-export const value = 1;',
    '+export const value = 3;',
  ].join('\n');

  await assert.rejects(() => patches.applyUnifiedDiff(diff), /duplicate file sections/);
  assert.equal(await fs.readFile(path.join(root, 'src', 'one.ts'), 'utf8'), 'export const value = 1;\n');
});

test('applyUnifiedDiff tolerates shifted hunks when context still uniquely matches', async () => {
  const root = await createRepo();
  const patches = service(root);
  const file = path.join(root, 'src', 'shifted.ts');
  await fs.writeFile(file, ['// inserted header', 'alpha', 'beta', 'gamma'].join('\n'), 'utf8');

  const diff = [
    '--- a/src/shifted.ts',
    '+++ b/src/shifted.ts',
    '@@ -1,3 +1,3 @@',
    ' alpha',
    '-beta',
    '+beta-updated',
    ' gamma',
  ].join('\n');

  await patches.applyUnifiedDiff(diff);
  assert.match(await fs.readFile(file, 'utf8'), /beta-updated/);
});

test('applyUnifiedDiff supports new files and rollback removes them', async () => {
  const root = await createRepo();
  const patches = service(root);
  const file = path.join(root, 'src', 'created.ts');
  const diff = [
    '--- /dev/null',
    '+++ b/src/created.ts',
    '@@ -0,0 +1,2 @@',
    '+export const created = true;',
    '+export const count = 1;',
  ].join('\n');

  const result = await patches.applyUnifiedDiff(diff);
  assert.match(await fs.readFile(file, 'utf8'), /created = true/);

  await patches.rollbackOperation(rollbackId(result));
  await assert.rejects(() => fs.readFile(file, 'utf8'), /ENOENT|no such file/i);
});

test('applyUnifiedDiff preserves CRLF and reports stale context clearly', async () => {
  const root = await createRepo();
  const patches = service(root);
  const file = path.join(root, 'src', 'crlf.ts');
  await fs.writeFile(file, 'alpha\r\nbeta\r\ngamma\r\n', 'utf8');

  const diff = [
    '--- a/src/crlf.ts',
    '+++ b/src/crlf.ts',
    '@@ -1,3 +1,3 @@',
    ' alpha',
    '-beta',
    '+beta-updated',
    ' gamma',
  ].join('\n');
  await patches.applyUnifiedDiff(diff);
  const current = await fs.readFile(file, 'utf8');
  assert.match(current, /beta-updated/);
  assert.match(current, /\r\n/);

  const stale = [
    '--- a/src/crlf.ts',
    '+++ b/src/crlf.ts',
    '@@ -1,3 +1,3 @@',
    ' alpha',
    '-non-existent',
    '+updated',
    ' gamma',
  ].join('\n');
  await assert.rejects(
    () => patches.applyUnifiedDiff(stale),
    /source no longer matches this diff.*refresh.*regenerate the patch/i,
  );
});

test('applyUnifiedDiff uses whitespace-tolerant matching without rewriting source indentation', async () => {
  const root = await createRepo();
  const patches = service(root);
  const file = path.join(root, 'src', 'fuzzy.ts');
  await fs.writeFile(file, [
    'export const f = () => {',
    '  // keep',
    "  if (status === 'F') {",
    '    return finished;',
    '  }',
    '  return upcoming;',
    '};',
  ].join('\r\n') + '\r\n', 'utf8');

  const diff = [
    '--- a/src/fuzzy.ts',
    '+++ b/src/fuzzy.ts',
    '@@ -3,3 +3,1 @@',
    "  if (status === 'F') {",
    '-    return finished;',
    '  }',
  ].join('\n');

  await patches.applyUnifiedDiff(diff);
  const current = await fs.readFile(file, 'utf8');
  assert.doesNotMatch(current, /return finished/);
  assert.match(current, /\r\n {2}if \(status === 'F'\) \{\r\n {2}\}\r\n/);
});

test('applyUnifiedDiff prefers exact matches and rejects ambiguous whitespace-only matches', async () => {
  const exactRoot = await createRepo();
  const exactPatches = service(exactRoot);
  const exactFile = path.join(exactRoot, 'src', 'exact.ts');
  await fs.writeFile(exactFile, ['value', '  value', 'tail'].join('\n'), 'utf8');

  await exactPatches.applyUnifiedDiff([
    '--- a/src/exact.ts',
    '+++ b/src/exact.ts',
    '@@ -2,2 +2,2 @@',
    '-  value',
    '+  value-updated',
    ' tail',
  ].join('\n'));
  assert.equal(await fs.readFile(exactFile, 'utf8'), ['value', '  value-updated', 'tail'].join('\n'));

  const ambiguousRoot = await createRepo();
  const ambiguousPatches = service(ambiguousRoot);
  await fs.writeFile(path.join(ambiguousRoot, 'src', 'ambiguous.ts'), ['  value', 'spacer', '    value'].join('\n'), 'utf8');
  await assert.rejects(
    () => ambiguousPatches.applyUnifiedDiff([
      '--- a/src/ambiguous.ts',
      '+++ b/src/ambiguous.ts',
      '@@ -1,1 +1,1 @@',
      '-value',
      '+value-updated',
    ].join('\n')),
    /ambiguous/,
  );
});

test('raw command execution preserves quoted && instead of splitting it', async () => {
  const root = await createRepo();
  const patches = service(root);

  const result = JSON.parse(await patches.runArbitraryCommand(`node -e "console.log('left && right')"`, 30_000)) as {
    status: string; exitCode: number | string | null; durationMs: number; timedOut: boolean; output: string; error: string | null;
  };
  assert.equal(result.status, 'passed');
  assert.equal(result.exitCode, 0);
  assert.equal(result.timedOut, false);
  assert.match(result.output, /left && right/);
  assert.equal(result.error, null);
});

test('raw command failures return structured execution facts instead of throwing away exit metadata', async () => {
  const root = await createRepo();
  const patches = service(root);
  const result = JSON.parse(await patches.runArbitraryCommand(`node -e "console.error('boom'); process.exit(7)"`, 30_000)) as {
    status: string; exitCode: number | string | null; durationMs: number; timedOut: boolean; output: string; error: string | null;
  };

  assert.equal(result.status, 'failed');
  assert.equal(result.exitCode, 7);
  assert.equal(result.timedOut, false);
  assert.match(result.output, /boom/);
  assert.equal(typeof result.durationMs, 'number');
  assert.equal(typeof result.error, 'string');
});

test('validation accepts safe targeted arguments for one command and passes them through npm', async () => {
  const root = await createRepo();
  const patches = service(root);
  await fs.writeFile(path.join(root, 'print-args.mjs'), 'console.log(JSON.stringify(process.argv.slice(2)));\n', 'utf8');
  await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ scripts: { test: 'node print-args.mjs' } }), 'utf8');

  const result = JSON.parse(await patches.runValidationSuite(['test:unit'], true, { failuresOnly: false }, ['tests/foo.test.ts', '--watch=false', 'foo bar'])) as {
    summary: { total: number; passed: number; failed: number };
    results: Array<{ output?: string }>;
  };

  assert.deepEqual(result.summary, { total: 1, passed: 1, failed: 0 });
  assert.match(result.results[0].output ?? '', /tests\/foo\.test\.ts/);
  assert.match(result.results[0].output ?? '', /--watch=false/);
  assert.match(result.results[0].output ?? '', /foo bar/);
  await assert.rejects(
    () => patches.runValidationSuite(['test:unit'], true, {}, ['tests/foo.test.ts && echo injected']),
    /Unsafe validation argument/,
  );
  await assert.rejects(
    () => patches.runValidationSuite(['test:unit', 'build'], true, {}, ['tests/foo.test.ts']),
    /exactly one command id/,
  );
});

test('validation suite returns compact status records without duplicate stdout/stderr payloads', async () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const patches = service(root);
  const result = JSON.parse(await patches.runValidationSuite(['typecheck'], true, {
    failuresOnly: true,
    maxOutputChars: 2_000,
  })) as {
    summary: { total: number; passed: number; failed: number };
    results: Array<Record<string, unknown>>;
  };

  assert.deepEqual(result.summary, { total: 1, passed: 1, failed: 0 });
  assert.equal(result.results[0].status, 'passed');
  assert.equal('stdout' in result.results[0], false);
  assert.equal('stderr' in result.results[0], false);
  assert.equal('command' in result.results[0], false);
});

test('rollback preserves a later edit and handles inverse snapshots', async () => {
  const root = await createRepo();
  const patches = service(root);
  const file = path.join(root, 'src', 'note.ts');
  await fs.writeFile(file, 'original\n');
  const id = rollbackId(await patches.writeFile('src/note.ts', 'agent\n'));
  await fs.writeFile(file, 'human\n');
  await assert.rejects(patches.rollbackOperation(id), /Rollback conflict/);
  assert.equal(await fs.readFile(file, 'utf8'), 'human\n');
  await fs.writeFile(file, 'agent\n');
  const inverse = rollbackId(await patches.rollbackOperation(id));
  assert.equal(await fs.readFile(file, 'utf8'), 'original\n');
  await patches.rollbackOperation(inverse);
  assert.equal(await fs.readFile(file, 'utf8'), 'agent\n');
});

test('rollback detects all conflicts before restoring any file', async () => {
  const root = await createRepo();
  const patches = service(root);
  const [a, b] = ['a', 'b'].map(name => path.join(root, 'src', name + '.ts'));
  await fs.writeFile(a, 'before-A\n');
  await fs.writeFile(b, 'before-B\n');
  const diff = [
    '--- a/src/a.ts', '+++ b/src/a.ts', '@@ -1 +1 @@', '-before-A', '+agent-A',
    '--- a/src/b.ts', '+++ b/src/b.ts', '@@ -1 +1 @@', '-before-B', '+agent-B', '',
  ].join('\n');
  const id = rollbackId(await patches.applyUnifiedDiff(diff));
  await fs.writeFile(b, 'human-B\n');
  await assert.rejects(patches.rollbackOperation(id), /Rollback conflict/);
  assert.equal(await fs.readFile(a, 'utf8'), 'agent-A\n');
  assert.equal(await fs.readFile(b, 'utf8'), 'human-B\n');
});

test('rollback refuses a recreated deletion and unverified legacy snapshots', async () => {
  const root = await createRepo();
  const patches = service(root);
  const file = path.join(root, 'src', 'note.ts');
  await fs.writeFile(file, 'original\n');
  const id = rollbackId(await patches.deletePath('src/note.ts'));
  await fs.writeFile(file, 'replacement\n');
  await assert.rejects(patches.rollbackOperation(id), /Rollback conflict/);
  const snapshot = path.join(root, '.ai-bridge', 'rollback', id + '.json');
  await fs.writeFile(snapshot, JSON.stringify({ files: [{ path: 'src/note.ts', existed: true, content: 'legacy' }] }));
  await assert.rejects(patches.rollbackOperation(id), /no verified post-edit state/);
  assert.equal(await fs.readFile(file, 'utf8'), 'replacement\n');
});

test('applyUnifiedDiff accepts a terminal LF on a mid-file hunk and keeps explicit blank context', async (t) => {
  const root = await createRepo();
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'src', 'terminator.ts');
  const before = 'alpha\n\nbeta\ngamma\nstill here\n';
  await fs.writeFile(file, before, 'utf8');
  const diff = [
    '--- a/src/terminator.ts',
    '+++ b/src/terminator.ts',
    '@@ -1,4 +1,4 @@',
    ' alpha', ' ', '-beta', '+updated', ' gamma', '',
  ].join('\n');
  const patches = service(root);
  const result = await patches.applyUnifiedDiff(diff);
  assert.equal(await fs.readFile(file, 'utf8'), 'alpha\n\nupdated\ngamma\nstill here\n');
  await patches.rollbackOperation(rollbackId(result));
  assert.equal(await fs.readFile(file, 'utf8'), before);
});

test('a newline-terminated stale hunk is still rejected without modifying the file', async (t) => {
  const root = await createRepo();
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'src', 'terminator.ts');
  const before = 'alpha\nnewer beta\ngamma\nstill here\n';
  await fs.writeFile(file, before, 'utf8');
  const diff = [
    '--- a/src/terminator.ts',
    '+++ b/src/terminator.ts',
    '@@ -1,3 +1,3 @@',
    ' alpha', '-beta', '+updated', ' gamma', '',
  ].join('\n');
  await assert.rejects(() => service(root).applyUnifiedDiff(diff), /context mismatch/i);
  assert.equal(await fs.readFile(file, 'utf8'), before);
});

test('applyUnifiedDiff does not mistake deleted SQL comments for file headers', async (t) => {
  const root = await createRepo();
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'src', 'comments.sql');
  await fs.writeFile(file, 'select 1;\n-- old comment\nselect 2;\n', 'utf8');
  const diff = [
    '--- a/src/comments.sql', '+++ b/src/comments.sql', '@@ -1,3 +1,3 @@',
    ' select 1;', '--- old comment', '+-- new comment', ' select 2;', '',
  ].join('\n');
  await service(root).applyUnifiedDiff(diff);
  assert.equal(await fs.readFile(file, 'utf8'), 'select 1;\n-- new comment\nselect 2;\n');
});

test('paired header-like content followed by a second hunk stays in the first hunk', async (t) => {
  const root = await createRepo();
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'src', 'markers.txt');
  await fs.writeFile(file, 'head\n-- old marker\nunchanged\nlater\ntail\n');
  const diff = [
    '--- a/src/markers.txt', '+++ b/src/markers.txt',
    '@@ -1,2 +1,2 @@', ' head', '--- old marker', '+++ new marker',
    '@@ -4,2 +4,2 @@', '-later', '+after', ' tail', '',
  ].join('\n');
  await service(root).applyUnifiedDiff(diff);
  assert.equal(await fs.readFile(file, 'utf8'), 'head\n++ new marker\nunchanged\nafter\ntail\n');
});

test('Git new-file and empty-file additions write the final LF and roll back exactly', async () => {
  const root = await createRepo();
  const patches = service(root);
  await fs.writeFile(path.join(root, 'src/empty.txt'), '');
  for (const [oldPath, target] of [['/dev/null', 'src/new.txt'], ['a/src/empty.txt', 'src/empty.txt']]) {
    const diff = [`--- ${oldPath}`, `+++ b/${target}`, '@@ -0,0 +1,2 @@', '+first', '+second', ''].join('\n');
    const id = rollbackId(await patches.applyUnifiedDiff(diff));
    assert.equal(await fs.readFile(path.join(root, target), 'utf8'), 'first\nsecond\n');
    await patches.rollbackOperation(id);
    if (oldPath === '/dev/null') {
      await assert.rejects(fs.access(path.join(root, target)), { code: 'ENOENT' });
    } else {
      assert.equal(await fs.readFile(path.join(root, target), 'utf8'), '');
    }
  }
});

test('patches with explicit EOF markers or mixed source endings reject without writes', async () => {
  const root = await createRepo();
  const patches = service(root);
  const file = path.join(root, 'src/original.txt');
  const diff = ['--- a/src/original.txt', '+++ b/src/original.txt', '@@ -1 +1 @@', '-content', '+content', '\\ No newline at end of file', ''].join('\n');
  await fs.writeFile(file, 'content\n');
  await assert.rejects(patches.applyUnifiedDiff(diff), /explicit no-newline markers are not supported/);
  assert.equal(await fs.readFile(file, 'utf8'), 'content\n');

  const mixed = 'first\r\ncontent\nlast\n';
  await fs.writeFile(file, mixed);
  const mixedDiff = ['--- a/src/original.txt', '+++ b/src/original.txt', '@@ -2 +2 @@', '-content', '+changed', ''].join('\n');
  await assert.rejects(patches.applyUnifiedDiff(mixedDiff), /cannot preserve mixed/);
  assert.equal(await fs.readFile(file, 'utf8'), mixed);
});
