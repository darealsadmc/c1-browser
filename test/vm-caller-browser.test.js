// What the code of a recorded page did with what its VM gave: six ways to send it, and two that send nothing of it.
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
const options = { skip: !ours && 'this browser has no recorder', timeout: 300000 };

const PROGRAM = `function f(salt) { const s = navigator.userAgent + navigator.platform + navigator.hardwareConcurrency
  + navigator.webdriver + navigator.language + screen.width + screen.height + screen.colorDepth;
  let h = salt; for (let i = 0; i < s.length; i++) { h = (h * 31 + s.charCodeAt(i)) % 65521; } return h; }`;
const vm = compile(PROGRAM, { seed: 4 })
  .source([7])
  .replace(/^([\s\S]*)\n(vm\()/, '(() => { $1\nreturn $2')
  .replace(/;?\s*$/, ' })()');

// What stands behind `const got = …;` and what the answer names. No name: it sent nothing of it.
const callers = {
  fetch: [`fetch('/got', { method: 'POST', body: JSON.stringify({ at: 1, t: got }) });`, /fetch argument 2 body$/],
  beacon: [`navigator.sendBeacon('/got', 't=' + got);`, /^Navigator\.sendBeacon argument 2$/],
  header: [
    `const x = new XMLHttpRequest(); x.open('GET', '/got'); x.setRequestHeader('x-t', String(got)); x.send();`,
    /^XMLHttpRequest\.setRequestHeader argument 2$/,
  ],
  image: [`new Image().src = '/got?t=' + got;`, /^(HTML)?Image(Element)?\.src =$/],
  cookie: [`document.cookie = 't=' + got;`, /^\w*Document\.cookie =$/],
  variable: [`window.token = got; navigator.sendBeacon('/got', 't=' + token);`, /^Navigator\.sendBeacon argument 2$/],
  other: [`navigator.sendBeacon('/other', 't=' + Math.random());`],
  // Another script sends this one, and a trace holds one script.
  global: [`window.token = got;`],
};

test('what the caller of a VM did with what it gave', options, async (t) => {
  const page = Object.keys(callers).map((name) => `<script src=/${name}.js></script>`).join(''); // prettier-ignore
  const server = http.createServer((q, r) => {
    const [body] = callers[/^\/(\w+)\.js$/.exec(q.url)?.[1]] ?? [];
    r.setHeader('content-type', body ? 'text/javascript' : 'text/html');
    r.end(body ? `(() => { const got = ${vm};\n${body} })();` : q.url === '/' ? `<!doctype html><title>t</title>${page}` : ''); // prettier-ignore
  });
  await new Promise((ok) => {
    server.listen(0, '127.0.0.1', ok);
  });
  const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'c1-vm-caller-')));
  t.after(() => {
    store.close?.();
    fs.rmSync(store.dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });
  const id = await capture(store, `http://127.0.0.1:${server.address().port}/`, { headless: true });
  server.closeAllConnections();
  server.close();

  const { call } = harness(store);
  for (const [name, [, expected]] of Object.entries(callers)) {
    const [{ id: number }] = store.all('SELECT id FROM scripts WHERE instance=? AND url LIKE ?', id, `%/${name}.js`);
    const about = await call('vm', { recording: `${id}:${number}` });
    const said = about.because.find((r) => r.startsWith('the program itself'));
    if (!expected) {
      assert.match(said, /nothing that this script sent is made of what it gave/, name);
      assert.equal(about.caller_sent, undefined, name);
      assert.equal(about.looks_like, 'readings', name);
      continue;
    }
    assert.match(said, name === 'cookie' ? /into a cookie$/ : /the code around it sent what it gave$/, name);
    assert.equal(about.looks_like, 'protection', name);
    assert.equal(about.caller_sent.values.length, 1, `${name}: ${about.caller_sent.values}`);
    assert.match(about.caller_sent.values[0], expected, name);
  }
});
