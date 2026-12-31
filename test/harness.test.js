import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import { PassThrough } from 'node:stream';
import { Store } from '../src/store.js';
import { harness } from '../src/verbs.js';
import { startRepl } from '../src/repl.js';
import { serve } from './fixture.js';

function temp(t) {
  // Hooks run in the order they were added, so closers are collected here and run before the folder is deleted.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-test-')),
    closers = [];
  t.after(async () => {
    for (const c of closers) await c();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { dir, closing: (c) => closers.push(c) };
}
function open(t) {
  const { dir, closing } = temp(t),
    store = new Store(dir);
  closing(() => store.close());
  return store;
}
function seed(store) {
  const run = (rand) => {
    const i = store.insert('instances', {
      label: 's',
      url: 'https://t.example/',
      started: '2026-01-01T00:00:00Z',
      ended: 'x',
    });
    store.insert('requests', {
      instance: i,
      url: 'https://t.example/p',
      method: 'POST',
      type: 'Fetch',
      status: 200,
      req_headers: JSON.stringify({ Cookie: `sid=secret${rand}`, accept: '*' }),
      req_body: store.put(Buffer.from(JSON.stringify({ rand, same: 1 }))),
    });
  };
  run('a');
  run('b');
}

test('notebook keeps findings with checked evidence across reopening', async (t) => {
  const { dir, closing } = temp(t);
  let store = new Store(dir);
  seed(store);
  closing(() => store.close());
  let h = harness(store);
  const n = await h.call('note', { target: 'https://T.example/x', text: 'rand changes', refs: ['request:1'] });
  assert.equal(n.target, 't.example');
  await assert.rejects(h.call('note', { target: 't.example', text: 'x', refs: ['request:99'] }), /No request 99/);
  await assert.rejects(h.call('note', { target: 't.example', text: 'x', refs: ['constructor:1'] }), /Bad reference/);
  const d = await h.call('diff', { a: 's', save: 't.example' });
  store.close();
  store = new Store(dir);
  h = harness(store);
  await h.call('revise', { id: n.id, text: 'rand is random' });
  const book = await h.call('notebook', { target: 't.example' });
  assert.deepEqual(
    book.map((x) => [x.kind, x.text === 'rand is random']),
    [
      ['finding', true],
      ['diff', false],
    ],
  );
  assert.equal(book[1].id, d.note);
  assert.ok(book[1].data.fields.some((f) => f.field.endsWith('.rand') && f.kind === 'signal'));
  assert.equal((await h.call('notebook'))[0].notes, 2);
});

test('masking hides credentials only when asked, and bad input is refused', async (t) => {
  const store = open(t);
  seed(store);
  assert.match(JSON.stringify(await harness(store, { mask: false }).call('request', { id: 1 })), /secreta/);
  const m = harness(store, { mask: true });
  for (const out of [await m.call('request', { id: 1 }), await m.call('diff', { a: 's', all: true })])
    assert.doesNotMatch(JSON.stringify(out), /secret[ab]/);
  await assert.rejects(m.call('capture', { url: 'file:///C:/Windows/win.ini' }), /Only http/);
  await assert.rejects(m.call('capture', { url: 'https://t.example', args: ['--x'] }), /Unknown argument/);
  await assert.rejects(m.call('body', { hash: '../../c1.sqlite' }), /Invalid hash/);
  await assert.rejects(m.call('show', { id: 'one' }), /Invalid id/);
});

test('REPL verbs take positional arguments and print awaited results', async (t) => {
  const store = open(t);
  seed(store);
  const input = new PassThrough(),
    output = new PassThrough();
  let text = '';
  output.on('data', (d) => {
    text += d;
  });
  const done = startRepl(store, { input, output, terminal: false });
  input.write(
    "note('t.example', 'from repl', ['instance:2'])\ndiff('s').then(d => 'signals=' + d.totals.signal)\nshow(99)\n",
  );
  for (let i = 0; i < 50 && !/No instance 99/.test(text); i++) await new Promise((r) => setTimeout(r, 50));
  input.end('.exit\n');
  await done;
  assert.match(text, /from repl/);
  assert.match(text, /signals=\d/);
  assert.match(text, /No instance 99/);
});

test('a model can capture, inspect and annotate over MCP', { timeout: 50000 }, async (t) => {
  const site = await serve(),
    { dir, closing } = temp(t);
  const p = spawn(process.execPath, [path.join(import.meta.dirname, '../src/cli.js'), 'mcp', '--data', dir], {
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const exited = new Promise((r) => p.once('exit', r));
  closing(async () => {
    p.stdin.end();
    await exited;
    await site.close();
  });
  const waiting = new Map();
  let next = 1;
  readline.createInterface({ input: p.stdout }).on('line', (l) => {
    const m = JSON.parse(l);
    waiting.get(m.id)?.(m);
  });
  const rpc = (method, params) =>
    new Promise((r) => {
      const id = next++;
      waiting.set(id, r);
      p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  const tool = async (name, args) => {
    const { result } = await rpc('tools/call', { name, arguments: args });
    const s = JSON.parse(result.content[0].text);
    return result.isError ? s.error : s.result;
  };
  const init = (
    await rpc('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 't', version: '1' },
    })
  ).result;
  assert.equal(init.protocolVersion, '2025-06-18');
  p.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  assert.ok((await rpc('tools/list')).result.tools.some((x) => x.name === 'notebook'));
  assert.equal((await rpc('nope')).error.code, -32601);
  const [i] = await tool('capture', { url: site.url, headless: true, timeout: 15000 });
  assert.equal(i.gaps, 0);
  const submit = (await tool('show', { id: i.id })).requests.find((r) => r.url.text.includes('/submit'));
  assert.doesNotMatch(JSON.stringify(await tool('request', { id: submit.id })), /a=1/);
  assert.match((await tool('body', { hash: submit.req_body })).data.text, /"p"/);
  await tool('note', { target: site.url, text: 'signed payload', refs: [`request:${submit.id}`] });
  assert.equal((await tool('notebook', { target: site.url }))[0].text.text, 'signed payload');
  assert.match(await tool('show', { id: 999 }), /No instance 999/);
});
