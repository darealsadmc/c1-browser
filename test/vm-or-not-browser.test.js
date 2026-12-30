// Which scripts of a recorded page are a VM: each one runs again offline with its steps, as for a site somebody visits.
// One visit is never enough to be sure of it, because a parser looks the same until it gets another text.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { compile } from '../bench/compile.js';
import { findBrave } from '../src/browser.js';
import { capture } from '../src/capture.js';
import { Store } from '../src/store.js';
import { harness } from '../src/verbs.js';

const ours = fs.existsSync(path.join(path.dirname(findBrave()), 'c1-interface'));
const options = { skip: !ours && 'this browser has no recorder', timeout: 180_000 };

const HASH = `function f(salt) { const s = navigator.language + location.search; let h = salt;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  document.title = '' + h; return h; }`;
const list = (length, below) => JSON.stringify(Array.from({ length }, (_, n) => (n * 7 + (n >> 2)) % below));
// What a site has besides, each with many choices by a number or a letter
const ORDINARY = {
  parser: `const text = '12 + 7 * (3 - 45) / 2; '.repeat(20); let at = 0, sum = 0;
    const number = () => { let n = 0; while (/[0-9]/.test(text[at])) n = n * 10 + Number(text[at++]); return n; };
    while (at < text.length) switch (text[at]) {
      case ' ': case '(': case ')': at++; break;
      case '+': case '-': case '*': case '/': sum = sum * 3 + text.charCodeAt(at++) | 0; break;
      case ';': sum ^= at++; break;
      default: sum = sum + number() | 0;
    } window.sum = sum;`,
  templates: `const T = [(d) => '<li>' + d + '</li>', (d) => '<b>' + d + '</b>', (d) => '<i>' + d + '</i>', (d) => '<p>' + d + '</p>'];
    let out = ''; for (const [n, k] of ${list(160, 4)}.entries()) out += T[k](n); window.out = out.length;`,
  modules: `const M = { 0: (e, r) => { e.a = r(1).b + 1; }, 1: (e, r) => { e.b = r(2).c * 2; }, 2: (e) => { e.c = screen.width; } };
    for (let k = 3; k < 60; k++) M[k] = (e, r) => { e.v = r(k - 1).v ?? r(0).a; };
    const had = {}; const r = (k) => { if (had[k]) return had[k]; const e = (had[k] = {}); M[k](e, r); return e; }; window.end = r(59).v;`,
  events: `const H = {}; for (let k = 0; k < 6; k++) (H[k] ??= []).push((d) => { window['n' + k] = (window['n' + k] ?? 0) + d; });
    for (const [n, k] of ${list(150, 6)}.entries()) for (const f of H[k]) f(n);`,
};

test('of the scripts of a page only the VM is called one', options, async (t) => {
  const files = { vm: compile(HASH, { seed: 9 }).source([7]), ...ORDINARY };
  const server = http.createServer((q, r) => {
    const file = files[q.url.slice(1, -3)];
    r.setHeader('content-type', file ? 'text/javascript' : 'text/html');
    r.end(file ? `(() => { ${file} })();` : `<!doctype html><title>t</title><link rel=icon href="data:,">${Object.keys(files).map((n) => `<script src="/${n}.js"></script>`).join('')}`); // prettier-ignore
  });
  await new Promise((ok) => {
    server.listen(0, '127.0.0.1', ok);
  });
  const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'c1-vm-or-not-')));
  t.after(() => {
    store.close?.();
    fs.rmSync(store.dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });
  const visit = (search) => capture(store, `http://127.0.0.1:${server.address().port}/${search}`, { headless: true });
  const [first, second] = [await visit('?a=1'), await visit('?somebody=else')];
  server.closeAllConnections();
  server.close();

  const { call } = harness(store);
  const script = (visited, name) => {
    const [{ id }] = store.all(`SELECT id FROM scripts WHERE instance=? AND url LIKE '%/${name}.js'`, visited);
    return `${visited}:${id}`;
  };
  const one = await call('vm', { recording: script(first, 'vm') });
  assert.equal(one.is_it_a_vm, 'possible');
  assert.match(one.reasons.join(), /not yet checked with another input/);
  const both = await call('vm', { recording: script(first, 'vm'), against: script(second, 'vm') });
  assert.equal(both.is_it_a_vm, 'vm', both.reasons.join('; '));
  for (const name of Object.keys(ORDINARY))
    await assert.rejects(call('vm', { recording: script(first, name) }), /No place was found where a number/, name);
});
