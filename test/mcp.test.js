// The server as a client meets it: both ways to begin, panels, ways of working, and the settings of the desktop app.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import readline from 'node:readline';
import test from 'node:test';
import { changeDesktop } from '../src/connect.js';
import { serveMcp } from '../src/mcp.js';
import { RECIPES } from '../src/recipes.js';
import { Store } from '../src/store.js';

const NEW = {
  _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} },
};

function begin(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-mcp-'));
  const store = new Store(dir);
  const [input, output] = [new PassThrough(), new PassThrough()];
  const done = serveMcp(store, { input, output });
  t.after(async () => {
    input.end();
    await done;
    store.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const waiting = new Map();
  readline.createInterface({ input: output }).on('line', (l) => {
    const m = JSON.parse(l);
    waiting.get(m.id)(m);
  });
  let id = 0;
  return (method, params) =>
    new Promise((r) => {
      waiting.set(++id, r);
      input.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
}

test('a client of the newest protocol needs no beginning, an older one still has it', async (t) => {
  const ask = begin(t);
  const { result: found } = await ask('server/discover', NEW);
  assert.equal(found.supportedVersions[0], '2026-07-28');
  assert.equal(found.resultType, 'complete');
  assert.ok(found.ttlMs > 0 && found.cacheScope === 'private');
  assert.match(found.instructions, /Begin with start/);
  assert.ok(found.capabilities.extensions['io.modelcontextprotocol/ui']);
  assert.equal((await ask('tools/list', NEW)).result.resultType, 'complete');

  const { result: old } = await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {} });
  assert.equal(old.protocolVersion, '2025-06-18');
  assert.equal(old.resultType, undefined);
  assert.equal((await ask('ping')).result.resultType, undefined);

  const { error } = await ask('tools/list', { _meta: { 'io.modelcontextprotocol/protocolVersion': '1900-01-01' } });
  assert.equal(error.code, -32022);
  assert.ok(error.data.supported.includes('2026-07-28'));
  assert.equal((await ask('nothing/here')).error.code, -32601);
});

test('a tool with a panel names a page that is there', async (t) => {
  const ask = begin(t);
  const { tools } = (await ask('tools/list')).result;
  const uri = tools.find((x) => x.name === 'show_site')._meta.ui.resourceUri;
  const [page] = (await ask('resources/read', { uri })).result.contents;
  assert.equal(page.mimeType, 'text/html;profile=mcp-app');
  assert.match(page.text, /ui\/initialize/);
  assert.doesNotMatch(page.text, /panel\.(js|css) \*\/|src="http|@import/, 'whole, and nothing from elsewhere');
  assert.equal((await ask('resources/read', { uri: 'ui://c1-browser/none' })).error.code, -32602);
  for (const x of tools) assert.ok(x.title && !x.annotations.title, x.name);
  await ask('initialize', { protocolVersion: '2025-03-26', capabilities: {} });
  for (const x of (await ask('tools/list')).result.tools) assert.equal(x.annotations.title, x.title);
});

test('ways of working are commands for a person and steps for a model, and name tools that exist', async (t) => {
  const ask = begin(t);
  const { prompts } = (await ask('prompts/list')).result;
  assert.deepEqual(
    prompts.map((p) => p.name),
    RECIPES.map((r) => r.name),
  );
  const { messages } = (await ask('prompts/get', { name: 'why-broken', arguments: { site: 'https://shop.example' } }))
    .result;
  assert.match(messages[0].content.text, /site: https:\/\/shop\.example[^]*1\. blame/);

  const names = (await ask('tools/list')).result.tools.map((x) => x.name);
  for (const { name, steps } of RECIPES)
    assert.ok(steps.filter((s) => names.some((n) => new RegExp(`\\b${n}\\b`).test(s))).length >= 2, name);

  const start = JSON.parse((await ask('tools/call', { name: 'start', arguments: {} })).result.content[0].text).result;
  assert.equal(start.allowed.level, 'read');
  assert.equal(start.recipes.length, RECIPES.length);
  assert.equal(start.recipes[0].recipe, RECIPES[0].name, 'our own names are not marked as the words of a page');
  assert.match(start.now.note, /not open/);
});

test('the desktop app keeps its other servers and settings', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-desktop-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'claude_desktop_config.json');
  const read = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(changeDesktop(path.join(dir, 'none'), { command: 'x' }), false, 'the app is not installed');
  assert.equal(changeDesktop(dir, { command: 'node' }), true, 'installed, but nobody made settings yet');
  fs.writeFileSync(
    file,
    JSON.stringify({ theme: 'dark', mcpServers: { other: { command: 'y' }, 'c1-browser': { command: 'old' } } }),
  );
  changeDesktop(dir, { command: 'new' });
  assert.deepEqual(read(), {
    theme: 'dark',
    mcpServers: { other: { command: 'y' }, 'c1-browser': { command: 'new' } },
  });
  assert.equal(changeDesktop(dir, null), true);
  assert.deepEqual(read(), { theme: 'dark', mcpServers: { other: { command: 'y' } } });
  assert.equal(changeDesktop(dir, null), false);
  fs.writeFileSync(file, '{ broken');
  assert.throws(() => changeDesktop(dir, { command: 'new' }), /not valid JSON/);
  assert.equal(fs.readFileSync(file, 'utf8'), '{ broken');
});
