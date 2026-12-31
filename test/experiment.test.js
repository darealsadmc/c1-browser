// A claim about a page, tested in the browser: offline, with one answer changed. Needs a build that can replay.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import readline from 'node:readline';
import test from 'node:test';
import { serveMcp } from '../src/mcp.js';
import { Store } from '../src/store.js';
import { harness } from '../src/verbs.js';
import { serve, skip } from './c1-page.js';

// Packs what it reads with a random number, so that only a replay can tell what a reading changes.
const PAGE = `<!doctype html><title>t</title><link rel=icon href="data:,"><script>
function mix(text) { let h = 7; for (const c of text) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h.toString(16); }
function unused() { return 'never'; }
const salt = Math.random();
const cores = navigator.hardwareConcurrency;
const width = screen.width; // read, but not sent
fetch('/in', { method: 'POST', body: JSON.stringify({ payload: mix(cores + '|' + salt), few: cores < 4 ? 'small machine' : 'ok' }) });
</script>`;

test('a claim is tested in a replay, and the notebook remembers it', { timeout: 100000 }, async (t) => {
  let posts = 0;
  const server = http.createServer((q, r) => {
    if (q.method === 'POST') posts++;
    r.setHeader('content-type', q.url === '/' ? 'text/html' : 'text/plain');
    r.end(q.url === '/' ? PAGE : 'ok');
  });
  await new Promise((r) => {
    server.listen(0, '127.0.0.1', r);
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-test-'));
  const store = new Store(dir);
  t.after(() => {
    server.close();
    store.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const { call } = harness(store, { typed: true, mask: true });
  const [{ id }] = await call('capture', {
    url: `http://127.0.0.1:${server.address().port}/`,
    headless: true,
    functions: true,
  });
  if (!JSON.parse(store.instance(id).config).exact && !process.env.C1_BROWSER) {
    t.skip('this browser does not keep answers');
    return;
  }
  const {
    scripts: [script],
  } = await call('code', { id });
  const { functions } = await call('code', { id, script: script.script, show: 'all' });
  assert.deepEqual(
    functions.filter((f) => f.data.name !== '(no name)').map((f) => [f.data.name, f.times]),
    [
      ['mix', 1],
      ['unused', 0],
    ],
  );

  const { id: note } = await call('note', {
    target: 'x',
    text: 'the payload holds the number of cores',
    refs: [`instance:${id}`],
  });
  const steps = [];
  const cores = { id, api: 'Navigator.hardwareConcurrency', value: '3' };
  const yes = await call('test', { ...cores, expect: 'changes', where: 'payload', note }, (...s) => steps.push(s));
  assert.equal(yes.result, 'pass', JSON.stringify(yes));
  assert.equal(yes.control.same, true);
  assert.equal(yes.state, 'supported');
  assert.equal(steps.length, 3);
  assert.equal((await call('test', { ...cores, expect: 'contains', text: 'small machine' })).result, 'pass');
  const no = await call('test', { id, api: 'Screen.width', value: '999', expect: 'changes', where: 'payload', note });
  assert.equal(no.result, 'fail', JSON.stringify(no));
  const [entry] = await call('notebook', { target: 'x' });
  assert.deepEqual([entry.state, entry.tests.length], ['refuted', 2]);
  assert.equal(store.all('SELECT count(*) n FROM instances')[0].n, 1, 'the runs of a test are not kept');
  assert.equal(posts, 1, 'no server saw a test');
});

test(
  'one call can be answered differently, and everything that follows is listed',
  { skip, timeout: 60000 },
  async (t) => {
    const home = await serve(t, {
      '/': ['text/html', '<!doctype html><title>t</title><link rel=icon href="data:,"><script src="/s.js"></script>'],
      '/s.js': [
        'text/javascript',
        `
const seen = [navigator.hardwareConcurrency, navigator.hardwareConcurrency];
if (seen[1] === 3) few();
function few() { screen.colorDepth; }
fetch('/in?salt=' + Math.random(), { method: 'POST', body: JSON.stringify({ first: seen[0], second: seen[1] }) });`,
      ],
    });
    const store = Store.temporary();
    t.after(() => store.remove());
    const { call } = harness(store, { typed: true });
    const [{ id }] = await call('capture', { url: `${home}/`, headless: true });
    const got = await call('what_if', { id, api: 'Navigator.hardwareConcurrency', value: '3', call: 2 });
    assert.equal(got.change.times, 1, JSON.stringify(got));
    assert.ok(got.changed, JSON.stringify(got));
    assert.deepEqual(
      got.changed.items.map((i) => /second$/.test(i.name)),
      [true],
      JSON.stringify(got),
    );
    assert.deepEqual(got.readings.items, [{ api: 'Screen.colorDepth', before: 0, after: 1 }]);
    assert.deepEqual([got.parted.api, got.parted.place.name], ['Screen.colorDepth', 'few']);
    await assert.rejects(
      call('what_if', { id, api: 'Navigator.hardwareConcurrency', value: '3', call: 9 }),
      /no such call/,
    );
  },
);

test('a client that asks for it hears how far a long task is', { timeout: 60000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-test-'));
  const store = new Store(dir);
  const [input, output] = [new PassThrough(), new PassThrough()];
  const done = serveMcp(store, { input, output });
  t.after(async () => {
    input.end();
    await done;
    store.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const server = http.createServer((q, r) => r.end('ok'));
  await new Promise((r) => {
    server.listen(0, '127.0.0.1', r);
  });
  t.after(() => server.close());
  const heard = [];
  const answered = new Promise((r) => {
    readline.createInterface({ input: output }).on('line', (l) => {
      const m = JSON.parse(l);
      if (m.id === 1) r(m);
      else heard.push(m);
    });
  });
  const args = {
    name: 'watch',
    arguments: { url: `http://127.0.0.1:${server.address().port}/`, seconds: 2, headless: true },
    _meta: { progressToken: 'p' },
  };
  input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: args })}\n`);
  assert.equal((await answered).result.isError, undefined);
  assert.deepEqual(
    heard.map((m) => [m.method, m.params.progressToken, m.params.progress, m.params.total]),
    [
      ['notifications/progress', 'p', 0, 2],
      ['notifications/progress', 'p', 1, 2],
    ],
  );
});
