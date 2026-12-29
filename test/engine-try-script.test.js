// A recorded page runs again with another script in it: one with an address and an integrity attribute, one inside a
// page whose policy names its digest, and one that looks at its own text.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { findBrave } from '../src/browser.js';
import { capture } from '../src/capture.js';
import { Store } from '../src/store.js';
import { harness } from '../src/verbs.js';

const ours = fs.existsSync(path.join(path.dirname(findBrave()), 'c1-interface'));
const digest = (text) => `sha256-${createHash('sha256').update(text).digest('base64')}`;
const send = (name, value) => `navigator.sendBeacon('/${name}', JSON.stringify(${value}));`;
// Obfuscated by hand: a list of texts and an index.
const FILE = `(() => { const _0 = ['userAgent', 'width', 'length'];
  const at = (n) => _0[n - 7];
  ${send('file', '{ ua: navigator[at(7)][at(9)], w: screen[at(8)], t: Date.now(), r: Math.random() }')}
})();`;
const INSIDE = `(() => { const now = Date.now(); ${send('inside', '{ t: now, h: screen.height }')} })();`;
const PROUD = `(() => { function own() { return navigator.language; } ${send('proud', '{ size: own.toString().length, l: own() }')} })();`;
const PAGE = `<!doctype html><meta charset=utf-8><title>t</title><script src=/file.js integrity="${digest(FILE)}"></script>
<script src=/proud.js></script><script>${INSIDE}</script>`;

test(
  'other code in the place of a recorded script',
  { skip: !ours && 'this browser has no recorder', timeout: 600000, todo: 'not seen passing yet' },
  async (t) => {
    const server = http.createServer((q, r) => {
      r.setHeader('content-type', q.url === '/' ? 'text/html' : 'text/javascript');
      if (q.url === '/') r.setHeader('content-security-policy', `script-src 'self' '${digest(INSIDE)}'`);
      r.end({ '/': PAGE, '/file.js': FILE, '/proud.js': PROUD }[q.url] ?? 'ok');
    });
    await new Promise((ok) => {
      server.listen(0, '127.0.0.1', ok);
    });
    const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'c1-try-')));
    t.after(() => {
      server.closeAllConnections();
      server.close();
      store.close?.();
      fs.rmSync(store.dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    });
    const id = await capture(store, `http://127.0.0.1:${server.address().port}/`, { headless: true });
    const number = (text) =>
      store.all('SELECT id, hash FROM scripts WHERE instance=?', id).find((s) => String(store.get(s.hash)) === text).id;
    const { call } = harness(store);
    const tried = (text, code) => call('try_script', { script: `${id}:${number(text)}`, ...(code && { code }) });

    const readable = await tried(FILE);
    assert.equal(readable.result, 'same', JSON.stringify(readable));
    assert.equal(readable.digests_renewed, 1);
    assert.ok(readable.compared >= 8, `${readable.compared} of ${readable.fields} fields`);

    const other = await tried(FILE, FILE.replace("'width'", "'height'"));
    assert.equal(other.result, 'different');
    assert.deepEqual(other.changed.items.map((i) => i.name.replace(/.*\//, '')), ['file#1 body(json).w']); // prettier-ignore
    assert.match(other.reads_itself, /^no/);

    const inside = await tried(INSIDE, INSIDE.replace('const now = Date.now();', '\n\n  const now = Date.now();'));
    assert.equal(inside.result, 'same', JSON.stringify(inside));
    assert.equal(inside.in_place, 'inside the page');

    const proud = await tried(PROUD, PROUD.replace('return navigator', 'return  navigator'));
    assert.equal(proud.result, 'different');
    assert.match(proud.reads_itself, /^yes/);
  },
);
