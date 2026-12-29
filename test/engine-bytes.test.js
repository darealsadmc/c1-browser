// Bytes, texts and promises in a real browser: what the V8 test program has no classes for. Each line of the page hands
// one text to fetch, and it is known in advance which reading is in it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { findBrave } from '../src/browser.js';
import { capture } from '../src/capture.js';
import { Store } from '../src/store.js';
import { follow } from '../src/taint.js';
import { traceRun } from '../src/trace-run.js';

const ours = fs.existsSync(path.join(path.dirname(findBrave()), 'c1-interface'));
const SCRIPT = `(async () => {
  const out = (name, value) => { document.title = name + ':' + value; };
  const w = String(screen.width), c = navigator.hardwareConcurrency;
  const hex = (bytes) => Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');
  const plain = new TextEncoder().encode('a\\u00e4' + w + 'z');
  out('encode', String.fromCharCode(...plain.subarray(3)));
  out('decode', new TextDecoder().decode(plain));
  out('part', new TextDecoder().decode(plain.slice(0, 3)) + '!');
  const room = new Uint8Array(20);
  new TextEncoder().encodeInto('b' + w, room.subarray(4));
  out('into', String.fromCharCode(room[4], room[5], room[0] + 65));
  out('atob', atob(btoa('ab' + w + 'cd')));
  out('digest', hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(w))));
  const raw = crypto.getRandomValues(new Uint8Array(16));
  out('random', hex(raw));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode('0123456789abcdef'), 'AES-CBC', false, ['encrypt', 'decrypt']);
  const iv = new Uint8Array(16);
  const box = await crypto.subtle.encrypt({ name: 'AES-CBC', iv }, key, new TextEncoder().encode('cores' + c));
  out('box', btoa(String.fromCharCode(...new Uint8Array(box))));
  crypto.subtle.decrypt({ name: 'AES-CBC', iv }, key, box).then((back) => {
    out('back', new TextDecoder().decode(back));
    fetch('/done', { method: 'POST', body: new TextEncoder().encode(JSON.stringify({ w, c })) });
  });
})()`;

test(
  'encoders, WebCrypto and promises keep the readings apart',
  { skip: !ours && 'this browser has no recorder', timeout: 240000, todo: 'not seen passing yet' },
  async (t) => {
    const server = http.createServer((q, r) => {
      r.setHeader('content-type', q.url === '/' ? 'text/html' : 'text/javascript');
      r.end({ '/': '<!doctype html><title>t</title><script src=/a.js></script>', '/a.js': SCRIPT }[q.url] ?? 'ok');
    });
    await new Promise((ok) => {
      server.listen(0, '127.0.0.1', ok);
    });
    const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'c1-bytes-')));
    t.after(() => {
      server.closeAllConnections();
      server.close();
      store.close?.();
      fs.rmSync(store.dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    });
    const id = await capture(store, `http://127.0.0.1:${server.address().port}/`, { headless: true });
    const { recording } = await traceRun(store, id, { level: 'steps', parts: [{ source: SCRIPT }] });
    const { handed, odd } = follow(recording.records);
    assert.equal(odd, 0);
    const found = {};
    for (const { to, pieces } of handed) {
      const text = pieces.map((p) => p.text).join('');
      if (!/title =$/.test(to)) continue;
      const letters = pieces.flatMap((p) => Array(p.text.length).fill([...p.from.keys()].sort().join('+') || '-'));
      const at = text.indexOf(':') + 1;
      found[text.slice(0, at - 1)] = { text: text.slice(at), letters: letters.slice(at) };
    }
    t.diagnostic(JSON.stringify(Object.entries(found).map(([name, { letters }]) => [name, [...new Set(letters)]])));
    const [w, cores] = ['Screen.width', 'Navigator.hardwareConcurrency'];
    const width = (n) => Array(n).fill(w);
    const size = found.decode.text.length - 3; // Digits of the width
    assert.deepEqual(found.encode.letters, [...width(size), '-']);
    assert.deepEqual(found.decode.letters, ['-', '-', ...width(size), '-']);
    assert.equal(found.part, undefined, 'nothing of a reading is in it');
    assert.deepEqual(found.into.letters, ['-', w, '-']);
    assert.deepEqual(found.atob.letters, ['-', '-', ...width(size), '-', '-']);
    assert.equal(found.digest.text.length, 64);
    assert.deepEqual([...new Set(found.digest.letters)], [w]);
    assert.deepEqual([...new Set(found.random.letters)], ['Crypto.getRandomValues']);
    assert.deepEqual([...new Set(found.box.letters)], [cores, '-'], 'the = at the end is the same for every value');
    assert.deepEqual([...new Set(found.back.letters)], [cores]);
    const sent = handed.find(({ to, pieces }) => /fetch$/.test(to) && /"w"/.test(pieces.map((p) => p.text).join('')));
    assert.deepEqual(
      sent?.pieces.filter((p) => p.from.size).map((p) => [...p.from.keys()].join()),
      [w, cores],
    );
  },
);
