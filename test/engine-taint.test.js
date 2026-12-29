// A page packs readings into what it sends. The recorded page runs again with every bytecode watched, and each part of
// the payload has to be led back to the reading it came from.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { findBrave } from '../src/browser.js';
import { capture } from '../src/capture.js';
import { Store } from '../src/store.js';
import { harness } from '../src/verbs.js';
import { follow, threadsOf } from '../src/taint.js';
import { traceRun } from '../src/trace-run.js';

const ours = fs.existsSync(path.join(path.dirname(findBrave()), 'c1-interface'));
const PACK = `(() => {
  const data = { v: 1 };
  data.cores = navigator.hardwareConcurrency;
  data.size = screen.width + 'x' + screen.height;
  data.agent = navigator.userAgent.slice(0, 7);
  const plain = JSON.stringify(data);
  let secret = '';
  for (let i = 0; i < plain.length; i++) secret += String.fromCharCode(plain.charCodeAt(i) ^ (i % 5));
  globalThis.plain = plain;
  fetch('/send?p=' + btoa(secret));
  fetch('/body', { method: 'POST', body: JSON.stringify({ ua: navigator.userAgent, w: screen.width }) });
})()`;
const PAGE = '<!doctype html><title>t</title><script src=/pack.js></script>';

test(
  'a packed payload leads back to the readings in it',
  { skip: !ours && 'this browser has no recorder', timeout: 120000 },
  async (t) => {
    const server = http.createServer((q, r) => {
      r.setHeader('content-type', q.url === '/' ? 'text/html' : 'text/javascript');
      r.end({ '/': PAGE, '/pack.js': PACK }[q.url] ?? 'ok');
    });
    await new Promise((ok) => {
      server.listen(0, '127.0.0.1', ok);
    });
    const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'c1-taint-')));
    t.after(() => {
      server.closeAllConnections();
      server.close();
      store.close?.();
      fs.rmSync(store.dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    });
    const id = await capture(store, `http://127.0.0.1:${server.address().port}/`, { headless: true });
    const { recording } = await traceRun(store, id, { level: 'steps', parts: [{ source: PACK }] });
    assert.deepEqual(recording.problems, []);
    assert.equal(threadsOf(recording.records).length, 1);
    const { handed, odd } = follow(recording.records);
    assert.equal(odd, 0);
    const sent = handed.find(({ to }) => /fetch$/.test(to));
    assert.ok(sent, JSON.stringify(handed.map((h) => h.to)));

    // What really went over the wire is what was followed.
    const [{ url }] = store.all("SELECT url FROM requests WHERE instance=? AND url LIKE '%/send%'", id);
    const text = sent.pieces.map((p) => p.text).join('');
    assert.ok(url.endsWith(text), `${url} and ${text}`);

    const secret = Buffer.from(text.split('p=')[1], 'base64').toString('latin1');
    const plain = [...secret].map((c, i) => String.fromCharCode(c.charCodeAt(0) ^ (i % 5))).join('');
    const data = JSON.parse(plain);
    // The sources of the characters of base64 that hold a part of the plain text.
    const start = text.length - Buffer.from(secret, 'latin1').toString('base64').length;
    const chars = sent.pieces.flatMap((p) => Array(p.text.length).fill([...p.from.keys()]));
    const sourcesOf = (part) => {
      const at = plain.indexOf(part);
      const [first, last] = [Math.floor((at * 4) / 3) + 1, Math.floor(((at + part.length) * 4) / 3) - 1];
      return [...new Set(chars.slice(start + first, start + last).flat())].sort();
    };
    assert.deepEqual(sourcesOf(data.agent), ['Navigator.userAgent']);
    assert.deepEqual(sourcesOf(data.size), ['Screen.height', 'Screen.width']);
    const all = new Set(chars.flat());
    assert.deepEqual([...all].sort(), [
      'Navigator.hardwareConcurrency',
      'Navigator.userAgent',
      'Screen.height',
      'Screen.width',
    ]);
    assert.deepEqual(sourcesOf('{"v":1'), [], 'what is constant has no source');

    // The options of a request are an object, and the readings are in one of its fields.
    const body = handed.filter(({ to, path: at }) => /fetch$/.test(to) && at[0] === 'body');
    const from = body.flatMap((h) => h.pieces.flatMap((p) => [...p.from.keys()]));
    assert.deepEqual([...new Set(from)].sort(), ['Navigator.userAgent', 'Screen.width']);

    // The same for people and agents.
    const [{ id: script }] = store.all("SELECT id FROM scripts WHERE instance=? AND url LIKE '%/pack.js'", id);
    const told = await harness(store, { typed: true }).call('taint', { id, script, to: 'fetch' });
    // Both requests: the packed address, and the body that stands in the options.
    assert.equal(told.total, 2);
    const [packed, inBody] = told.handed.map((h) => new Set(h.parts.flatMap((p) => p.made_of.texts ?? p.made_of)));
    assert.deepEqual(packed, all);
    assert.deepEqual(inBody, new Set(['Navigator.userAgent', 'Screen.width']));
    assert.equal(told.handed[0].parts[0].data.source, 'untrusted_value');
  },
);
