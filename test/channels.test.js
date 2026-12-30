// What does not go through ordinary requests: WebRTC and WebTransport. And what must not be recorded at all: private
// windows.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { launchQuiet, testBuild } from '../src/browser.js';
import { captureQuiet } from '../src/capture.js';
import { addressOf, Peers } from '../src/peers.js';
import { Store } from '../src/store.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const OURS = testBuild();
const skip = !fs.existsSync(OURS) && 'needs our own browser build';
const AWAY = ['--window-position=-32000,-32000', '--disable-features=CalculateNativeWinOcclusion'];
// A Python that has aioquic. Node has no HTTP/3 of its own.
const PYTHON = process.env.C1_WEBTRANSPORT_PYTHON;

async function setup(t, script) {
  const site = http.createServer((q, r) => {
    r.setHeader('content-type', q.url === '/' ? 'text/html' : 'text/javascript');
    r.end(q.url === '/' ? '<!doctype html><link rel=icon href="data:,"><script src="/a.js"></script>' : script);
  });
  await new Promise((r) => {
    site.listen(0, '127.0.0.1', r);
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-channels-'));
  const store = new Store(dir);
  const before = process.env.C1_BROWSER;
  process.env.C1_BROWSER = OURS;
  t.after(() => {
    site.close();
    site.closeAllConnections();
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
    if (before === undefined) delete process.env.C1_BROWSER;
  });
  return { store, dir, home: `http://127.0.0.1:${site.address().port}` };
}
const eventsOf = (store, id) =>
  store.all('SELECT data FROM events WHERE instance=?', id).map((e) => JSON.parse(e.data));
const framesOf = (store, id) =>
  store
    .all('SELECT * FROM frames WHERE instance=?', id)
    .map((f) => ({ url: f.url, direction: f.direction, text: store.get(f.body).toString() }));

test('messages of a data channel are one conversation, and candidates name addresses', () => {
  const peers = new Peers();
  const one = (channel, type, sent, text, size = text.length) =>
    peers.add({ mark: [4, 1, 1], channel, type, sent, label: 'chat', bytes: Buffer.from(text), size, time: 1 });
  assert.equal(one(1, 'text', true, 'hi').isNew, true);
  const { item, messages, isNew } = one(1, 'text', false, 'cut', 900);
  assert.equal(isNew, false);
  assert.deepEqual([item.url, item.sent, item.received, item.messages], ['webrtc:chat', 2, 900, 2]);
  assert.deepEqual(
    messages.map((m) => m.whole),
    [true, false],
  );
  const candidate = 'candidate:842163049 1 udp 1677729535 203.0.113.7 46154 typ srflx raddr 0.0.0.0 rport 0';
  one(2, 'candidate', true, candidate);
  assert.deepEqual(one(2, 'candidate', true, candidate).item.ownAddresses, ['203.0.113.7:46154 (srflx)']);
  assert.equal(addressOf('candidate:'), undefined);
});

test(
  'WebRTC messages, descriptions and addresses are recorded with the function that sent them',
  { skip, timeout: 60000 },
  async (t) => {
    const { store, home } = await setup(
      t,
      `
const a=new RTCPeerConnection(),b=new RTCPeerConnection();
a.onicecandidate=e=>e.candidate&&b.addIceCandidate(e.candidate);b.onicecandidate=e=>e.candidate&&a.addIceCandidate(e.candidate);
const c=a.createDataChannel('beacon');
b.ondatachannel=({channel})=>{channel.onmessage=e=>channel.send('got '+(typeof e.data==='string'?e.data:'bytes'))};
function report(){c.send('fingerprint');c.send(new Uint8Array([1,2,3]));c.send('L'.repeat(100000))}
c.onopen=report;
(async()=>{await a.setLocalDescription();await b.setRemoteDescription(a.localDescription);await b.setLocalDescription();await a.setRemoteDescription(b.localDescription)})()`,
    );
    const id = await captureQuiet(store, `${home}/`, { args: AWAY });
    const talks = eventsOf(store, id).filter((e) => e.method === 'WebRTC');
    const channels = talks.filter((e) => e.url === 'webrtc:beacon');
    assert.equal(channels.length, 2, 'both ends are on this page');
    const sender = channels.find((e) => e.who?.fn === 'report');
    assert.ok(sender, 'the function that sent it is named');
    assert.equal(sender.sent, 11 + 3 + 100000, 'sizes are whole even when the text is not');
    assert.equal(talks.filter((e) => e.url === 'webrtc:connection').length, 2);
    const texts = framesOf(store, id)
      .filter((f) => f.url === 'webrtc:beacon')
      .map((f) => `${f.direction} ${f.text.slice(0, 30)}`);
    for (const wanted of ['sent fingerprint', 'received fingerprint', 'sent got fingerprint', 'received got bytes'])
      assert.ok(texts.includes(wanted), `${wanted} in ${texts}`);
    const setup1 = framesOf(store, id)
      .filter((f) => f.url === 'webrtc:connection')
      .map((f) => f.text);
    assert.equal(setup1.filter((s) => s.startsWith('v=0')).length, 4, 'an own and a foreign description at each end');
    assert.ok(
      talks.some((e) => e.ownAddresses?.length),
      'the addresses a page learns this way',
    );
    const gaps = store.all('SELECT detail FROM gaps WHERE instance=?', id).map((g) => g.detail);
    assert.ok(
      gaps.some((g) => /only the first 65536 of 100000 bytes/.test(g)),
      'what was not kept is said',
    );
  },
);

test(
  'WebTransport streams and datagrams are recorded in both directions',
  { skip: skip || (!PYTHON && 'set C1_WEBTRANSPORT_PYTHON to a Python with aioquic'), timeout: 60000 },
  async (t) => {
    const server = spawn(PYTHON, [path.join(import.meta.dirname, 'data/webtransport_server.py')], {
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    t.after(() => server.kill());
    const { port, hash } = JSON.parse(
      await new Promise((r) => {
        server.stdout.once('data', r);
      }),
    );
    const { store, home } = await setup(
      t,
      `
async function send(){
const w=new WebTransport('https://127.0.0.1:${port}/x',{serverCertificateHashes:[{algorithm:'sha-256',value:new Uint8Array(${JSON.stringify(hash)})}]});await w.ready;
const say=t=>new TextEncoder().encode(t),d=w.datagrams,dw=(d.writable??d.createWritable()).getWriter(),dr=d.readable.getReader();dw.write(say('ping'));await dr.read();
const one=await w.createBidirectionalStream(),two=await w.createBidirectionalStream(),p=one.writable.getWriter(),q=two.writable.getWriter();
await p.write(say('first '));await q.write(say('second'));await p.write(say('half'));await p.close();await q.close();
await Promise.all([one,two].map(s=>new Response(s.readable).text()));w.close({closeCode:7,reason:'done'})}
send()`,
    );
    const id = await captureQuiet(store, `${home}/`, { args: AWAY });
    const all = eventsOf(store, id).filter((e) => e.method === 'WebTransport');
    assert.equal(all.length, 1);
    assert.equal(all[0].who?.fn, 'send');
    assert.ok(all[0].page, 'it belongs to the page');
    const texts = framesOf(store, id)
      .map((f) => `${f.direction} ${f.text}`)
      .sort();
    assert.deepEqual(texts, [
      'received answer:first half',
      'received answer:second',
      'received echo:ping',
      'sent first half',
      'sent ping',
      'sent second',
    ]);
  },
);

test(
  'a private window leaves nothing in the recording, unless it is asked for',
  { skip, timeout: 60000 },
  async (t) => {
    const { dir, home } = await setup(t, `document.cookie='secretcookie=1';fetch('/secretrequest')`);
    const record = async (name, ...args) => {
      const file = path.join(dir, name);
      const browser = launchQuiet(`${home}/`, { record: file, args: [...AWAY, ...args] });
      await sleep(6000);
      await browser.close();
      return fs.readFileSync(file);
    };
    const holds = (bytes, text) => bytes.includes(text) || bytes.includes(Buffer.from(text, 'utf16le'));
    const [hidden, asked] = await Promise.all([
      record('a.c1rec', '--incognito'),
      record('b.c1rec', '--incognito', '--c1-record-private'),
    ]);
    for (const text of ['secretcookie', 'secretrequest', new URL(home).host]) {
      assert.equal(holds(hidden, text), false, `${text} was recorded`);
      assert.equal(holds(asked, text), true, `${text} is missing although it was asked for`);
    }
  },
);
