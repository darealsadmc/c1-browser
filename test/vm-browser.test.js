// The VM of a recorded page: the session runs again offline with every bytecode of the script written down.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { readSaved } from '../bench/benchmark/saved.js';
import { compile } from '../bench/compile.js';
import { findBrave } from '../src/browser.js';
import { capture } from '../src/capture.js';
import { Store } from '../src/store.js';
import { harness } from '../src/verbs.js';

const ours = fs.existsSync(path.join(path.dirname(findBrave()), 'c1-interface'));
const options = { skip: !ours && 'this browser has no recorder', timeout: 180000 };

// What it reads differs between browsers, and one side of its choice never runs.
const PROGRAM = `function f(salt) { const s = navigator.userAgent + navigator.platform + navigator.hardwareConcurrency
  + navigator.webdriver + navigator.language + screen.width + screen.height + screen.colorDepth;
  let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  if (h === salt) { h = h ^ 1234; } navigator.sendBeacon('/v', '' + h); return h; }`;

test('the program of a VM in a recorded page', options, async (t) => {
  const script = compile(PROGRAM, { seed: 4 }).source([7]);
  const server = http.createServer((q, r) => {
    r.setHeader('content-type', q.url === '/vm.js' ? 'text/javascript' : 'text/html');
    r.end(q.url === '/vm.js' ? script : '<!doctype html><title>t</title><script src=/vm.js></script>');
  });
  await new Promise((ok) => {
    server.listen(0, '127.0.0.1', ok);
  });
  const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'c1-vm-page-')));
  t.after(() => {
    store.close?.();
    fs.rmSync(store.dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });
  const id = await capture(store, `http://127.0.0.1:${server.address().port}/`, { headless: true });
  server.closeAllConnections();
  server.close();
  const [{ id: number }] = store.all("SELECT id FROM scripts WHERE instance=? AND url LIKE '%/vm.js'", id);

  const { call } = harness(store);
  const about = await call('vm', { recording: `${id}:${number}` });
  assert.equal(about.opcodes_explained, about.opcodes);
  assert.equal(about.steps_explained, about.steps);
  assert.equal(about.looks_like, 'protection');
  assert.ok(about.browser_uses.values.includes('navigator.userAgent read 1x'));
  assert.ok(about.browser_uses.values.includes('navigator.sendBeacon called 1x'));
  assert.match(about.run.algorithms.map((a) => a.algorithm).join(), /FNV-1a/);
  const { code } = await call('vm', { recording: `${id}:${number}`, show: 'code' });
  assert.match(code.text, /navigator\.userAgent/);
  assert.match(code.text, /\/\/ never ran/);
  assert.doesNotMatch(code.text, /stopped/);
  // The VM held the text that the recorded page sent, in the register that it gave to sendBeacon.
  const [{ req_body: body }] = store.all("SELECT req_body FROM requests WHERE instance=? AND url LIKE '%/v'", id);
  const sent = store.get(body).toString();
  assert.match(sent, /^-?\d+$/);
  const { values, steps } = await call('vm', { recording: `${id}:${number}`, show: 'values' });
  const { name } = values.find((v) => v.role === 'registers').data;
  const last = await call('vm', { recording: `${id}:${number}`, show: 'state', step: steps - 1, limit: 100 });
  const { cells } = last.data.values.find((v) => v.name === name);
  const texts = cells.map((c) => /= "(-?\d+)" /.exec(c)?.[1]).filter(Boolean);
  assert.deepEqual(texts, [sent]);

  // The regression check replays the same script of the session, and nothing of it differs from what V8 wrote.
  const saved = await readSaved(`${id}:${number}`, store);
  assert.equal(saved.says[0].explained, steps);
  assert.equal(saved.values.odd, 0);
  assert.ok(saved.values.compared > 0);
});
