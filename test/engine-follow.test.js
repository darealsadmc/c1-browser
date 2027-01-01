// core/src/taint and src/taint.js say the same of what a page in a real browser hands out: bytes, encoders, ciphers,
// objects of the browser and everything else that the V8 test program does not have.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { findBrave } from '../src/browser.js';
import { capture } from '../src/capture.js';
import { Store } from '../src/store.js';
import { followInJavaScript, threadsOf } from '../src/taint.js';
import { traceRun } from '../src/trace-run.js';
import { IN_BROWSER } from './core-follow-edges.js';
import { fromCore, told } from './core-follow.js';
import { skip } from './built-core.js';

const ours = fs.existsSync(path.join(path.dirname(findBrave()), 'c1-interface'));
const SCRIPT = `(async () => {
  const out = (value) => { document.title = '=' + value; };
  const r = Math.random(), q = screen.width / 7, w = String(1 + Math.random());
  ${IN_BROWSER.map((line, n) => `try { ${line} } catch (e) { document.title = '#${n} failed: ' + e + r; }`).join('\n')}
  fetch('/done');
})()`;

test(
  'what a page hands out has the same sources in Rust',
  { skip: skip || (!ours && 'this browser has no recorder'), timeout: 240_000 },
  async (t) => {
    const server = http.createServer((q, r) => {
      r.setHeader('content-type', q.url === '/' ? 'text/html' : 'text/javascript');
      r.end({ '/': '<!doctype html><title>t</title><script src=/a.js></script>', '/a.js': SCRIPT }[q.url] ?? 'ok');
    });
    await new Promise((ok) => {
      server.listen(0, '127.0.0.1', ok);
    });
    const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'c1-follow-')));
    t.after(() => {
      server.closeAllConnections();
      server.close();
      store.close?.();
      fs.rmSync(store.dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    });
    const id = await capture(store, `http://127.0.0.1:${server.address().port}/`, { headless: true });
    const { recording } = await traceRun(store, id, { level: 'steps', parts: [{ source: SCRIPT }] });
    const [thread] = threadsOf(recording.records);
    const mine = recording.records.filter((r) => `${r.process}:${r.stream}` === thread);
    const [js, rust] = [followInJavaScript, fromCore].map((how) => told(how([...mine])));
    const texts = js.handed.map(({ pieces }) => pieces.map(({ text }) => text).join(''));
    assert.deepEqual(
      texts.filter((text) => /^#\d+ failed/.test(text)),
      [],
      'every program ran to its end',
    );
    for (const [n, one] of js.handed.entries()) assert.deepEqual(rust.handed[n], one);
    assert.deepEqual(rust, js);
    assert.ok(js.handed.length > 100, `only ${js.handed.length} values were handed out`);
  },
);
