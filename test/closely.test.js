// Which calls a browser of ours writes down with line, arguments and result: the first ones of every API, those of a
// new line at any time, what is taken from a list, what a database keeps, and with --c1-record-all every single one.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { launchQuiet, testBuild } from '../src/browser.js';
import { allCallsIn } from '../src/counts.js';
import { RecordingReader } from '../src/recording.js';
import { Session } from '../src/session.js';

const skip = !fs.existsSync(testBuild()) && 'needs our own browser build';

// Opens the page until it says it is done, and gives back what was recorded.
async function visit(t, script, { args = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-closely-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }));
  const done = Promise.withResolvers();
  const site = http.createServer((request, response) => {
    let sent = '';
    request.on('data', (piece) => {
      sent += piece;
    });
    request.on('end', () => {
      const isScript = request.url === '/worker.js';
      response.setHeader('content-type', isScript ? 'text/javascript' : 'text/html');
      const begin = "const isWorker = typeof document === 'undefined';\n";
      if (isScript) response.end(begin + script);
      else response.end(`<!doctype html><link rel=icon href="data:,"><body><script>${begin}${script}</script>`);
      if (request.url.startsWith('/done')) done.resolve(sent);
    });
  });
  await new Promise((ok) => {
    site.listen(0, '127.0.0.1', ok);
  });
  t.after(() => {
    site.closeAllConnections();
    site.close();
  });
  const record = path.join(dir, 'a.c1rec');
  const home = `http://127.0.0.1:${site.address().port}/`;
  const browser = launchQuiet(home, { record, args: ['--headless=new', ...args] });
  let said;
  try {
    said = await done.promise;
    await new Promise((ok) => {
      setTimeout(ok, 1500); // The last numbers are written a second later.
    });
  } finally {
    await browser.close();
  }
  const bytes = new Uint8Array(fs.readFileSync(record));
  const session = new Session();
  session.feed(bytes);
  session.end();
  const reader = new RecordingReader();
  const calls = [...reader.feed(Buffer.from(bytes))].filter((r) => r.kind === 'ApiCall' || r.kind === 'ApiAnswer');
  return {
    said,
    calls: calls.map((r) => ({ kind: r.kind, ...r.fields })),
    items: session.items,
    totals: session.totals,
    raws: session.raws,
  };
}

const MANY = `
  for (let i = 1; i <= 100000; i++) {
    if (i === 60000) localStorage.getItem('late');
    else localStorage.getItem('always');
  }
  fetch('/done');`;

test('a new line is told after the limit of an API', { skip, timeout: 90000 }, async (t) => {
  const { calls } = await visit(t, MANY);
  const reads = calls.filter((c) => c.name === 'getItem');
  const late = reads.find((c) => c.arguments[0].value === 'late');
  assert.ok(late?.stack.length, 'the call has its line');
  assert.ok(reads.length < 100, `${reads.length} records for one line that always does the same`);
});

// An answer out of a cache is in no request. Each way of reading has an answer of its own, longer than one record. The
// number says how many calls ask for the content: `body` and the text() of another Response are two.
const READ = {
  'text()': ['(r) => r.text()'],
  'clone().text()': ['(r) => r.clone().text()'],
  'blob()': ['(r) => r.blob()'],
  'clone().blob()': ['(r) => r.clone().blob()'],
  'body, to its end': ['async (r) => { if (r.body) for await (const part of r.body); }'],
  'body, one read': ['(r) => r.body.getReader().read()'],
  'clone().body': ['(r) => end(r.clone().body)'],
  'body.tee()': ['(r) => Promise.all(r.body.tee().map(end))'],
  'body through a decoder': ['(r) => end(r.body.pipeThrough(new TextDecoderStream()))'],
  'new Response(body)': ['(r) => new Response(r.body).text()', 2],
  'textStream()': ['(r) => end(r.textStream())'],
};
const storedFor = (way) => JSON.stringify({ way, text: 'x'.repeat(100_000) });
const READS = `(async () => {
  const end = async (stream) => { const reader = stream.getReader(); while (!(await reader.read()).done); };
  const cache = await caches.open('c');
  const text = 'x'.repeat(100_000);
  const ways = { ${Object.entries(READ).map(([way, [code]]) => `${JSON.stringify(way)}: ${code}`)} };
  const read = async (way, type, get) => {
    await cache.put('/stored', new Response(new Blob([JSON.stringify({ way, text })]), { headers: { 'content-type': type } }));
    await get(await cache.match('/stored'));
  };
  const failed = {};
  for (const [way, get] of Object.entries(ways)) await read(way, 'application/json', get).catch((e) => { failed[way] = String(e); });
  await read('code', 'text/javascript', (r) => end(r.body));
  await read('picture', 'image/png', (r) => r.blob());
  fetch('/done', { method: 'POST', body: JSON.stringify(failed) });
})();`;
test(
  'what a page reads of an answer out of a cache is recorded, whichever way it reads',
  { skip, timeout: 90000 },
  async (t) => {
    const { said, items, raws } = await visit(t, READS);
    assert.deepEqual(JSON.parse(said), {}, 'the page could read all of them');
    const answers = items.filter((i) => i?.how === 'was answered').map((i) => String(raws.get(i.id)?.value));
    for (const [way, [, asked = 1]] of Object.entries(READ))
      await t.test(way, () => {
        const mine = answers.filter((answer) => answer.startsWith(`{"way":${JSON.stringify(way)}`));
        assert.equal(mine.length, asked, 'one answer for each call');
        // One read gives what had come by then.
        if (way === 'body, one read') assert.ok(storedFor(way).startsWith(mine[0]));
        else for (const answer of mine) assert.ok(answer === storedFor(way), `${answer.length} characters`);
      });
    await t.test('code and pictures are not', () => {
      assert.ok(!answers.some((answer) => /"way":"(code|picture)"/.test(answer)));
    });
  },
);

test('--c1-record-all writes every call of the sites it names', { skip, timeout: 180000 }, async (t) => {
  const { calls } = await visit(t, MANY, { args: ['--c1-record-all=127.0.0.1'] });
  const reads = calls.filter((c) => c.name === 'getItem' && c.stack.length);
  assert.equal(reads.length, 100000);
});
test('--c1-record-all leaves other sites as they are', { skip, timeout: 90000 }, async (t) => {
  const { calls } = await visit(t, MANY, { args: ['--c1-record-all=example.com'] });
  assert.ok(calls.filter((c) => c.name === 'getItem').length < 100);
});

// Stores an id in both and reads it on the next visit, in the page and in a worker.
const STORES = `
  const mine = isWorker ? 'worker' : 'page';
  const answerOf = (request) => new Promise((ok, no) => {
    request.onsuccess = () => ok(request.result);
    request.onerror = () => no(request.error);
  });
  (async () => {
    const opening = indexedDB.open('ids-' + mine);
    opening.onupgradeneeded = () => opening.result.createObjectStore('ids');
    const db = await answerOf(opening);
    const store = () => db.transaction('ids', 'readwrite').objectStore('ids');
    const known = await answerOf(store().get('visitor'));
    if (!known) await answerOf(store().put({ id: 'db-' + mine }, 'visitor'));
    const cache = await caches.open('ids');
    const kept = await cache.match('/id-' + mine);
    if (kept) await kept.text();
    else await cache.put('/id-' + mine, new Response('cache-' + mine));
    if (isWorker) return postMessage(!!known);
    const worker = new Worker('/worker.js');
    await new Promise((ok) => { worker.onmessage = ok; });
    if (known) return fetch('/done');
    location.href = '/again';
  })();`;

test('what a page stores in IndexedDB and Cache and reads again is told', { skip, timeout: 90000 }, async (t) => {
  const { calls } = await visit(t, STORES);
  for (const who of ['page', 'worker']) {
    const has = (list, value) => list.some((v) => typeof v?.value === 'string' && v.value.includes(value));
    const put = calls.find((c) => c.api === 'IDBObjectStore' && c.name === 'put' && has(c.arguments, `db-${who}`));
    assert.ok(put?.stack.length, `${who}: put with its value and line`);
    assert.equal(put.arguments[1].value, 'visitor');
    assert.ok(
      calls.some((c) => c.name === 'Response' && has(c.arguments, `cache-${who}`)),
      `${who}: into the cache`,
    );
    const answers = calls.filter((c) => c.kind === 'ApiAnswer');
    assert.ok(has(answers, `db-${who}`), `${who}: out of the database`);
    assert.ok(has(answers, `cache-${who}`), `${who}: out of the cache`);
  }
});

const LISTS = `
  document.body.insertAdjacentHTML('beforeend', '<p class="one two" data-id="7"></p><form name=mine><input name=email></form>');
  const p = document.querySelector('p');
  document.querySelectorAll('p')[0];
  document.forms.mine;
  document.forms.mine.email;
  document.all[0];
  p.classList[1];
  p.dataset.id;
  document.mine;
  getComputedStyle(p)[0];
  navigator.plugins[0];
  [...document.querySelectorAll('p')];
  document.forms.nothing;
  chrome.loadTimes();
  chrome.csi();
  try { new Navigator(); } catch {}
  try { document.createElement('1'); } catch {}
  for (let i = 0; i < 50000; i++) document.all[1];
  fetch('/done');`;

test('what a script takes from a list, and who tried what throws, is told', { skip, timeout: 90000 }, async (t) => {
  const { calls, totals } = await visit(t, LISTS);
  const told = calls.filter((c) => c.stack?.length);
  const has = (api, name, ...args) =>
    told.some((c) => c.api === api && c.name === name && args.every((a, i) => c.arguments?.[i]?.value === a));
  assert.ok(has('NodeList', 'item', 0) && has('HTMLAllCollection', 'item', 0) && has('DOMTokenList', 'item', 1));
  assert.ok(has('HTMLCollection', 'namedItem', 'mine') && has('HTMLFormElement', 'namedItem', 'email'));
  assert.ok(has('DOMStringMap', 'namedItem', 'id') && has('HTMLDocument', 'namedItem', 'mine'));
  assert.ok(told.some((c) => c.api.startsWith('CSSStyle') && c.name === 'item' && typeof c.value === 'string'));
  assert.ok(!has('HTMLCollection', 'namedItem', 'nothing'));
  assert.equal(told.filter((c) => c.api === 'PluginArray' && c.name === 'item').length, 1, 'told once and not twice');
  assert.ok(has('chrome', 'loadTimes') && has('chrome', 'csi'));
  assert.ok(
    told.some((c) => c.name === 'Navigator' && c.valueKind === 'threw'),
    'who tried new Navigator()',
  );
  assert.ok(told.some((c) => c.name === 'createElement' && c.valueKind === 'threw' && c.arguments[0].value === '1'));
  // A loop leaves few records and an exact number.
  assert.ok(told.filter((c) => c.api === 'HTMLAllCollection').length < 60);
  const exact = totals.filter((one) => one.name === 'HTMLAllCollection.item').map((one) => one.n);
  assert.equal(
    exact.reduce((sum, n) => sum + n, 0),
    50001,
  );
});

test('all calls of a line are counted whether they are told or not', { skip, timeout: 90000 }, async (t) => {
  const { items } = await visit(t, 'for (let i = 0; i < 1500; i++) navigator.platform; fetch("/done")');
  assert.equal(allCallsIn(items.filter((i) => i.name === 'Navigator.platform')), 1500);
});
