import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { createBridgeServer, createBridgeServices } from '../src/createBridgeServer.js';
import { WorkspaceService } from '../src/services/workspaces.js';
import { registeredTool } from './helpers/mcp.js';

async function createServer(prefix: string) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  await fs.mkdir(path.join(root, 'src'), { recursive: true });
  const stateRoot = await fs.mkdtemp(path.join(os.tmpdir(), `${prefix}-state-`));
  const workspaces = new WorkspaceService(stateRoot);
  await workspaces.trustWorkspace({ id: 'repo', path: root });
  return { root, server: createBridgeServer(createBridgeServices(root, workspaces)) };
}

test('code.search defaults to bounded matches and truncates pathological single lines explicitly', async () => {
  const { root, server } = await createServer('bridge-public-search-bounds-');
  const lines = Array.from({ length: 230 }, (_, index) => `needle ${index} ${'x'.repeat(index === 0 ? 2_000 : 10)}`);
  await fs.writeFile(path.join(root, 'src', 'many.ts'), lines.join('\n'), 'utf8');

  const response = await registeredTool(server, 'code.search')({
    queries: [{ query: 'needle', glob: 'src/**/*.ts' }],
  });
  const payload = JSON.parse(response.content[0].text);
  assert.equal(payload.results[0].matches.length, 200);
  assert.equal(payload.results[0].truncated, true);
  assert.equal(payload.results[0].matches[0].textTruncated, true);
  assert.ok(payload.results[0].matches[0].text.length <= 1_001);
});

test('code.search reports one invalid regex without discarding valid sibling queries', async () => {
  const { root, server } = await createServer('bridge-public-search-errors-');
  await fs.writeFile(path.join(root, 'src', 'one.ts'), 'export const needle = true;\n', 'utf8');

  const response = await registeredTool(server, 'code.search')({
    queries: [
      { query: 'needle', glob: 'src/**/*.ts' },
      { query: '[', glob: 'src/**/*.ts', isRegex: true },
    ],
  });
  const payload = JSON.parse(response.content[0].text);
  assert.equal(payload.results[0].matches.length, 1);
  assert.match(payload.results[1].error, /regular expression|regex|pattern/i);
});

test('code.read refuses batch output beyond the public response budget instead of dumping megabytes', async () => {
  const { root, server } = await createServer('bridge-public-read-bounds-');
  await fs.writeFile(path.join(root, 'src', 'one.txt'), 'a'.repeat(170_000), 'utf8');
  await fs.writeFile(path.join(root, 'src', 'two.txt'), 'b'.repeat(170_000), 'utf8');

  const response = await registeredTool(server, 'code.read')({
    files: [{ path: 'src/one.txt' }, { path: 'src/two.txt' }],
  });
  const payload = JSON.parse(response.content[0].text);
  assert.equal(payload.outputLimited, true);
  assert.equal(payload.files[0].status, 'ok');
  assert.equal(payload.files[1].status, 'error');
  assert.match(payload.files[1].error, /output limit.*line range/i);
});

test('code.references exposes lexical incoming/outgoing semantics rather than caller/callee claims', async () => {
  const { root, server } = await createServer('bridge-public-references-');
  await fs.writeFile(path.join(root, 'src', 'refs.ts'), [
    'export function target() { return 1; }',
    'export function consumer() { return target(); }',
  ].join('\n'), 'utf8');

  const incoming = await registeredTool(server, 'code.references')({
    symbolName: 'target',
    direction: 'incoming',
  });
  const incomingPayload = JSON.parse(incoming.content[0].text);
  assert.equal(incomingPayload.direction, 'incoming');
  assert.equal(incomingPayload.basis, 'lexical-identifier-matching');
  assert.ok(incomingPayload.matches.some((match: { name: string }) => match.name === 'consumer'));

  const outgoing = await registeredTool(server, 'code.references')({
    symbolName: 'consumer',
    direction: 'outgoing',
  });
  const outgoingPayload = JSON.parse(outgoing.content[0].text);
  assert.ok(outgoingPayload.matches.some((match: { name: string }) => match.name === 'target'));
});

test('compact search and read are opt-in formatting changes only', async (t) => {
  const { root, server } = await createServer('bridge-compact-parity-');
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, 'src', 'one.txt'), 'needle alpha\nneedle beta\n', 'utf8');
  for (const [name,args] of [
    ['code.search', {queries: [{query: 'needle', glob: 'src/one.txt', maxMatches: 1}]}],
    ['code.read', {files: [{path: 'src/one.txt', startLine: 1, endLine: 1}, {path: 'src/missing.txt'}]}],
  ] as const) {
    const tool = registeredTool(server, name);
    const normal = (await tool(args)).content[0].text;
    const compact = (await tool({...args, compact: true})).content[0].text;
    assert.deepEqual(JSON.parse(compact), JSON.parse(normal));
    assert.ok(Buffer.byteLength(compact) < Buffer.byteLength(normal));
    assert.equal((await tool({...args, compact: false})).content[0].text, normal);
  }
});

test("text-only read returns the same checked bytes without a JSON envelope", async (t) => {
  const {root,server} = await createServer("bridge-textonly-");
  t.after(() => fs.rm(root,{recursive:true,force:true}));
  const tool = registeredTool(server,"code.read");
  await fs.writeFile(path.join(root,"src","plain.txt"),'{"looks":"like JSON"}\r\nlast\n');
  await fs.writeFile(path.join(root,"src","empty.txt"),"");
  await fs.writeFile(path.join(root,"src","guarded.txt"),"safe\n"+"sk-"+"x".repeat(24)+"\n");
  for (const files of [
    [{path:"src/plain.txt"}],
    [{path:"src/plain.txt",startLine:2,endLine:2}],
    [{path:"src/empty.txt"}],
    [{path:"src/guarded.txt",startLine:2,endLine:2,redactSecrets:true}],
  ]) {
    const normal = JSON.parse((await tool({files,compact:true})).content[0].text).files[0];
    assert.equal(normal.status,"ok");
    const raw = await tool({files,textOnly:true});
    assert.equal(raw.isError,undefined);
    assert.equal(raw.content[0].text,normal.content);
  }
  for (const files of [
    [{path:"src/missing.txt"}],
    [{path:"src/guarded.txt",startLine:1,endLine:1}],
    [{path:"src/empty.txt"},{path:"src/plain.txt"}],
  ]) {
    const rejected = await tool({files,textOnly:true});
    assert.equal(rejected.isError,true);
  }
});
