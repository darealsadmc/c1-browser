// The VM of a recorded page: the session runs again offline with every bytecode of the script written down.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { readSaved } from '../bench/benchmark/saved.js';
import { compile } from '../bench/compile.js';
import { serveInterface } from '../scripts/interface.js';
import { findBrave } from '../src/browser.js';
import { capture } from '../src/capture.js';
import { Store } from '../src/store.js';
import { harness } from '../src/verbs.js';
import { keepTrace } from '../src/vm-recording.js';
import { start, until } from './c1-page.js';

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

  // The same steps in the VM view: each of its parts has something, and the last step holds what was sent.
  const file = path.join(store.dir, 'steps.c1rec');
  await keepTrace(store, `${id}:${number}`, file);
  const panel = await serveInterface(file);
  t.after(panel.close);
  const c1 = await (await start(t, { args: ['--window-size=1400,900'] })).open(`${panel.url}#VM`);
  const rows = (name) => `[...document.querySelectorAll('[data-grid="${name}"] .row')].map((r) => r.innerText.replace(/\\s+/g, ' ').trim())`; // prettier-ignore
  const turn = (name) =>
    c1(`[...document.querySelectorAll('.chips button')].find((b) => b.textContent.startsWith('${name}')).click()`);
  await until('the program', () => c1(rows('vm-program')), (r) => r.length > 20); // prettier-ignore
  await c1(`(() => { const i = document.querySelector('.step'); i.value = ${steps - 1}; i.dispatchEvent(new Event('change')); })()`); // prettier-ignore
  await until('what was sent', () => c1(rows('vm-state')), (r) => r.some((x) => x.includes(sent))); // prettier-ignore
  await turn('Program');
  await until('the code', () => c1(rows('vm-code')), (r) => r.some((x) => /navigator\.userAgent/.test(x))); // prettier-ignore
  await turn('Graph');
  await until('the blocks', () => c1(`document.querySelectorAll('.flow .line').length`), (n) => n > 20); // prettier-ignore
  await turn('Opcodes');
  const opcodes = await until('the opcodes', () => c1(rows('vm-opcodes')), (r) => r.length === about.opcodes); // prettier-ignore
  assert.ok(opcodes.length > 5);
  await turn('Values');
  await until('the values', () => c1(`document.getElementById('view').innerText`), (s) => s.includes(name)); // prettier-ignore
  await turn('Sent');
  await until('what left the VM', () => c1(`document.getElementById('view').innerText`), (s) => /sendBeacon/.test(s)); // prettier-ignore
  await turn('Reading');
  await until('how sure it is', () => c1(`document.getElementById('view').innerText`), (s) => /checked|fits|assumed/.test(s)); // prettier-ignore
});
