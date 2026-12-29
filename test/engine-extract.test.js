// The whole way in a browser: a site whose VM packs readings into a payload, and the code of one field of it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { findBrave } from '../src/browser.js';
import { capture } from '../src/capture.js';
import { importRecording } from '../src/import.js';
import { Store } from '../src/store.js';
import { harness } from '../src/verbs.js';
import { FIELDS, payloadSite } from './payload-site.js';

const ours = fs.existsSync(path.join(path.dirname(findBrave()), 'c1-interface'));

async function visited(t, url) {
  const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'c1-extract-')));
  t.after(() => {
    store.close?.();
    fs.rmSync(store.dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });
  // A capture keeps no recording of the engine, so its recording is saved as a session, as one from `c1 live` is.
  const file = path.join(store.dir, 'visit.c1rec');
  await capture(store, url, { headless: true, recorded: (made) => fs.copyFileSync(made, file) });
  return { id: importRecording(store, file), call: harness(store).call };
}

test(
  'the code of one field of a recorded request',
  { skip: !ours && 'this browser has no recorder', timeout: 300000 },
  async (t) => {
    const site = await payloadSite();
    t.after(() => site.close());
    const { call, id } = await visited(t, site.url);
    for (const field of ['fp', 'scr']) {
      const answer = await call('extract', { recording: String(id), field });
      assert.match(answer.checked ?? JSON.stringify(answer), /gave exactly the recorded value/);
      assert.deepEqual(answer.inputs.map((i) => i.api).sort(), [...FIELDS[field]].sort());
      assert.ok(answer.inputs.every((i) => i.event > 0));
      assert.ok(answer.size.after.lines < 12, answer.code.text);
      // What the program of the site does, with values that no recording has.
      const [first, second] = answer.inputs.map((i) => i.data.name);
      const { code } = answer;
      const made = runInNewContext(`(${code.text})`);
      if (field === 'scr') assert.equal(Number(made({ [first]: 1000 })), 1000 ^ 23);
      else {
        let h = 0x811c9dc5;
        for (const c of 'another agent|77') h = Math.imul(h ^ c.charCodeAt(0), 16777619);
        assert.equal(Number(made({ [first]: 'another agent', [second]: 77 })), h >>> 0);
      }
    }
  },
);

const SENDER = `const width = screen.width;
const bytes = new Uint8Array(8);
new DataView(bytes.buffer).setUint32(0, width * 3);
for (let i = 4; i < 8; i++) bytes[i] = bytes[i - 1] ^ (width >>> i);
fetch('/bytes', { method: 'POST', body: bytes });
const words = new TextEncoder().encode('w' + width);
for (let i = 0; i < words.length; i++) words[i] ^= 0xa5;
const xhr = new XMLHttpRequest();
xhr.open('POST', '/xhr');
xhr.send(new Blob([words]));
const socket = new WebSocket(location.href.replace('http', 'ws') + 'socket');
socket.binaryType = 'arraybuffer';
socket.onopen = () => {
  socket.send('hello ' + (width ^ 77));
  socket.send(bytes.slice(2, 6).buffer);
};`;

// Takes connections and nothing more, which is all that sending needs.
function acceptSocket(request, socket) {
  const key = `${request.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`;
  const accept = createHash('sha1').update(key).digest('base64');
  const head = ['HTTP/1.1 101 Switching Protocols', 'Upgrade: websocket', 'Connection: Upgrade'];
  socket.write([...head, `Sec-WebSocket-Accept: ${accept}`, '', ''].join('\r\n'));
  socket.on('error', () => {});
  socket.resume();
}

test(
  'bytes given to fetch and XHR, and an honest answer for a WebSocket',
  { skip: !ours && 'this browser has no recorder', timeout: 300000 },
  async (t) => {
    const page = '<!doctype html><title>bytes</title><script src=/send.js></script>';
    const server = http.createServer((q, r) => {
      r.setHeader('content-type', q.url === '/' ? 'text/html' : 'text/javascript');
      r.end({ '/': page, '/send.js': SENDER }[q.url] ?? 'ok');
    });
    server.on('upgrade', acceptSocket);
    await new Promise((ok) => {
      server.listen(0, '127.0.0.1', ok);
    });
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
    const { id, call } = await visited(t, `http://127.0.0.1:${server.address().port}/`);
    const { events } = await call('events', { recording: String(id), kind: 'send', limit: 100 });
    const eventOf = (name) => events.find((e) => JSON.stringify(e).includes(name)).event;
    const asked = [{ event: eventOf('/bytes') }, { event: eventOf('/xhr') }];
    const messages = { recording: String(id), event: eventOf('/socket') };
    await assert.rejects(call('extract', messages), /2 messages were sent here/);
    assert.match((await call('extract', { ...messages, message: 2 })).missing, /cannot be traced yet/);
    for (const which of asked) {
      const about = { recording: String(id), ...which };
      const answer = await call('extract', { ...about, show: 'file' });
      assert.match(answer.checked ?? JSON.stringify(answer), /gave exactly the recorded value/, JSON.stringify(answer));
      assert.deepEqual(answer.inputs.map((i) => i.api), ['Screen.width']); // prettier-ignore
      const ran = spawnSync(process.execPath, ['-'], { input: answer.code.text, encoding: 'utf8' });
      assert.equal(ran.status, 0, `${answer.code.text}\n${ran.stderr}`);
      const steps = await call('extract', { ...about, show: 'steps' });
      assert.ok(steps.calculations.length > 0 && steps.size.unknown_sources === 0, JSON.stringify(steps));
    }
  },
);
