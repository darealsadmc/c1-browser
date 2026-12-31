// A page whose timer does nothing is done, although the recorder hears of each turn. See src/recorded-work.js.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { findBrave, testBuild } from '../src/browser.js';
import { capture } from '../src/capture.js';
import { Store } from '../src/store.js';
import { traceSwitch } from '../src/trace-run.js';
import { serve } from './c1-page.js';

const OURS = testBuild();
const skip = !fs.existsSync(OURS ?? findBrave()) && 'needs our own browser build';
const PAGES = {
  'a timer that does nothing': ['setInterval(() => { globalThis.x = 1 }, 300)', false],
  'an animation that does nothing': ['(function f() { globalThis.x = 1; requestAnimationFrame(f) })()', false],
  'a timer that sends something': ["let n = 0; setInterval(() => { fetch('/x' + n++) }, 700)", true],
};
for (const [name, [code, isBusy]] of Object.entries(PAGES))
  test(`a page with ${name} ${isBusy ? 'runs to the limit' : 'is done'}, also with a trace`, { skip }, async (t) => {
    const site = http.createServer((q, r) => {
      r.writeHead(200, { 'content-type': 'text/html' });
      r.end(q.url === '/' ? `<!doctype html><link rel=icon href="data:,"><script>${code}</script>` : 'ok');
    });
    await new Promise((ok) => site.listen(0, '127.0.0.1', ok));
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-work-'));
    const store = new Store(folder);
    t.after(() => {
      store.close();
      fs.rmSync(folder, { recursive: true, force: true });
      site.close();
      site.closeAllConnections();
    });
    const url = `http://127.0.0.1:${site.address().port}/`;
    const id = await capture(store, url, { headless: true, timeout: 12000, recorded: () => {} });
    const gaps = store.all("SELECT what FROM gaps WHERE instance=? AND what='timeout'", id);
    assert.equal(gaps.length, isBusy ? 1 : 0);
  });

// The other half: work of which the recorder hears nothing but steps is waited for, in a replay as payload makes it.
const LOOP = 'for (let i = 0; i < times; i++) x = (x * 31 + i) | 0;';
const SENDS = "globalThis.y = x; fetch('/result', { method: 'POST', body: 'done' });";
const WORK = {
  'one long turn': `onload = () => setTimeout(() => { let x = 1; const times = 1.6e7; ${LOOP} ${SENDS} }, 100);`,
  'many short turns': `let x = 1, n = 0; const times = 3000;
    const part = () => { ${LOOP} if (++n < 300) setTimeout(part, 4); else { ${SENDS} } }; onload = part;`,
};
for (const [name, code] of Object.entries(WORK))
  test(`a page that calculates in ${name} is waited for`, { skip, timeout: 120000 }, async (t) => {
    const page = `<!doctype html><link rel=icon href="data:,"><script>${PAGES['a timer that does nothing'][0]};${code}</script>`;
    const home = await serve(t, { '/': ['text/html', page], '/result': ['text/plain', 'ok'] });
    const store = Store.temporary();
    t.after(() => store.remove());
    const url = `${home}/`;
    const visit = await capture(store, url, { headless: true });
    const args = [traceSwitch({ level: 'steps' })];
    const options = { headless: true, args, idle: 4000, soonest: 1000, timeout: 60000, recorded: () => {} };
    const id = await capture(store, url, { ...options, replay: store.instance(visit) });
    assert.equal(store.all("SELECT * FROM requests WHERE instance=? AND method='POST'", id).length, 1);
    // Whether the order held is another question: with build 51 it does not in the short turns.
    const gaps = store.all("SELECT what FROM gaps WHERE instance=? AND what<>'replay-differs'", id);
    assert.deepEqual(gaps, []);
  });
