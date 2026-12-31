// What a replay hands back beyond single values, and in which order things happen in it. Local pages only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { capture } from '../src/capture.js';
import { tell } from '../src/replay.js';
import { Store } from '../src/store.js';
import { makeTapes, readTapes } from '../src/tape.js';
import { ANSWER } from '../src/answers.js';

const page = (code) =>
  `<!doctype html><title>more</title><body><script>const out = {};
const send = () => fetch('/result', { method: 'POST', body: JSON.stringify(out) });
${code}</script>`;

const ANSWERS = page(`(async () => {
  localStorage.color = 'red';
  out.property = localStorage.color;
  out.method = localStorage.getItem('color');
  out.missing = localStorage.getItem('nothing');
  out.languages = [navigator.languages, navigator.languages === navigator.languages, Object.isFrozen(navigator.languages)];
  out.zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const address = URL.createObjectURL(new Blob(['inside']));
  out.address = address;
  out.inside = await (await fetch(address)).text();
  URL.revokeObjectURL(address);
  out.gone = await fetch(address).then(() => false, () => true);
  out.hints = await navigator.userAgentData.getHighEntropyValues(['platformVersion', 'architecture']);
  out.estimate = await navigator.storage.estimate();
  const video = { contentType: 'video/webm; codecs="vp8"', width: 640, height: 480, bitrate: 1e6, framerate: 30 };
  out.decoding = (await navigator.mediaCapabilities.decodingInfo({ type: 'file', video })).supported;
  const pair = await crypto.subtle.generateKey({ name: 'RSA-OAEP', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['encrypt', 'decrypt']);
  const hex = (bytes) => [...new Uint8Array(bytes)].join();
  out.key = hex(await crypto.subtle.exportKey('spki', pair.publicKey));
  out.secret = hex(await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, pair.publicKey, new Uint8Array(9)));
  // Two questions at once, answered in any order.
  out.both = await Promise.all([navigator.storage.persisted(), navigator.storage.estimate()]);
  send();
})().catch((e) => { out.error = String(e); send(); });`);

// Timers due at nearly the same moment, and two workers that talk whenever they please.
const TALK = `let n = 0; const say = () => { let x = 0; for (let i = 0; i < 2e5 * Math.random(); i++) x += i; postMessage(n); if (++n < 15) setTimeout(say, Math.random() * 4); }; say();`;
const ORDER = page(`
  out.order = [];
  let left = 30 + 40;
  const came = (what) => { out.order.push(what); if (!--left) send(); };
  for (const name of ['a', 'b']) {
    const w = new Worker(URL.createObjectURL(new Blob([${JSON.stringify(TALK)}])));
    w.onmessage = (e) => came(name + e.data);
  }
  setTimeout(() => came('t0'), 5); setTimeout(() => came('t1'), 5.4);
${Array.from({ length: 38 }, (_, i) => `  setTimeout(() => came('u${i}'), 5 + Math.random() * 40);`).join('\n')}`);

// The same for frames that write to their page, and for workers that write to a port. Each has something of its own to
// say when.
const say = (where) =>
  `let n = 0; const say = () => { ${where}.postMessage(n); if (++n < 15) setTimeout(say, Math.random() * 4); }; say();`;
const PORTS = page(`
  out.order = [];
  let left = 4 * 15 + 20;
  const came = (what) => { out.order.push(what); if (!--left) send(); };
  const frames = [0, 1].map(() => Object.assign(document.createElement('iframe'), { srcdoc: ${JSON.stringify(`<script>${say('parent')}</script>`).replaceAll('</', '<\\/')} }));
  onmessage = (e) => came('f' + frames.findIndex((f) => f.contentWindow === e.source) + e.data);
  document.body.append(...frames);
  for (const name of ['a', 'b']) {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = (e) => came(name + e.data);
    new Worker(URL.createObjectURL(new Blob([${JSON.stringify(`onmessage = ({ ports: [port] }) => { ${say('port')} }`)}]))).postMessage(0, [port2]);
  }
  for (let i = 0; i < 20; i++) setTimeout(() => came('t' + i), 5 + Math.random() * 60);`);

const SLOW = page(`
  const began = Date.now(), at = [];
  let n = 0;
  const every = setInterval(() => { at.push(Date.now() - began); if (++n === 4) clearInterval(every); }, 700);
  setTimeout(() => { clearTimeout(never); out.at = at; out.whole = Date.now() - began; send(); }, 5000);
  const never = setTimeout(() => { out.never = 1; }, 6000);`);

async function site(t, body, idle = 1500) {
  const server = http.createServer((q, r) => {
    r.setHeader('content-type', q.url === '/' ? 'text/html' : 'text/plain');
    r.end(q.url === '/' ? body : 'ok');
  });
  await new Promise((ok) => {
    server.listen(0, '127.0.0.1', ok);
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-test-'));
  const store = new Store(dir);
  t.after(() => {
    server.close();
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return async (replay) => {
    const began = Date.now();
    const options = { headless: true, idle, timeout: 30000, replay };
    const id = await capture(store, `http://127.0.0.1:${server.address().port}/`, options);
    const took = Date.now() - began;
    const [r] = store.all("SELECT req_body FROM requests WHERE instance=? AND method='POST'", id);
    assert.ok(r, 'the page sent its result');
    const given = JSON.parse(store.get(r.req_body));
    return { id, given, took, store, config: JSON.parse(store.instance(id).config), source: store.instance(id) };
  };
}
const old = (t, { config }) => {
  if (config.exact || process.env.C1_BROWSER) return false;
  t.skip('this browser does not keep answers');
  return true;
};

test('promises, lists, storage and blobs are told again', { timeout: 120000 }, async (t) => {
  const visit = await site(t, ANSWERS);
  const first = await visit();
  if (old(t, first)) return;
  assert.equal(first.given.error, undefined);
  assert.ok(first.given.gone && first.given.inside === 'inside');
  const again = await visit(first.source);
  const { replay } = again.config;
  assert.deepEqual(again.given, first.given, tell(replay).join('\n'));
  assert.equal(replay.renamed, 0);
  assert.equal(replay.real, 0, tell(replay).join('\n'));

  // Values this browser would never give, to see that they come from the tape.
  const json = (run, value) => ({ ...run, kind: ANSWER.json, text: Buffer.from(JSON.stringify(value), 'utf16le') });
  const text = (run, value) => ({ ...run, kind: ANSWER.latin1, text: Buffer.from(value) });
  const { store } = first;
  const tape = makeTapes(readTapes(store.get(first.config.tape)), (run) => {
    if (run.api === 'Navigator.get languages') return json(run, ['tlh', 'eo']);
    if (run.api === 'Storage.getItem' && run.kind === ANSWER.latin1) return text(run, 'blue');
    if (run.api === 'StorageManager.estimate result 0') return json(run, { quota: 7, usage: 3 });
    return run;
  });
  store.update('instances', first.id, { config: JSON.stringify({ ...first.config, tape: store.put(tape) }) });
  const { given } = await visit(store.instance(first.id));
  assert.deepEqual(given.languages, [['tlh', 'eo'], true, true]);
  assert.deepEqual([given.property, given.method, given.missing], ['blue', 'blue', null]);
  assert.deepEqual(given.estimate, { quota: 7, usage: 3 });
});

test('timers and the messages of workers come in the recorded order', { timeout: 150000 }, async (t) => {
  const visit = await site(t, ORDER);
  const first = await visit();
  if (old(t, first)) return;
  for (let i = 0; i < 3; i++) {
    const again = await visit(first.source);
    assert.deepEqual(again.given.order, first.given.order, tell(again.config.replay).join('\n'));
  }
});

test('so do the messages of frames and of ports', { timeout: 150000 }, async (t) => {
  const visit = await site(t, PORTS);
  const first = await visit();
  if (old(t, first)) return;
  for (let i = 0; i < 3; i++) {
    const again = await visit(first.source);
    assert.deepEqual(again.given.order, first.given.order, tell(again.config.replay).join('\n'));
  }
});

test('a replay does not wait for timers, and the page cannot tell', { timeout: 120000 }, async (t) => {
  const visit = await site(t, SLOW, 5500); // Quiet for as long as the longest timer.
  const first = await visit();
  if (old(t, first)) return;
  const again = await visit(first.source);
  assert.deepEqual(again.given, first.given, tell(again.config.replay).join('\n'));
  t.diagnostic(`${first.took} ms, then ${again.took} ms`);
  assert.ok(again.took < first.took - 3000, `${first.took} ms, then ${again.took} ms`);
});

// Found by the verifier: these clocks run on in a replay, and the report still says that the page was told the same.
const HIDDEN_CLOCKS = page(`(async () => {
  const later = () => new Promise((r) => setTimeout(r, 40));
  out.origin = performance.toJSON().timeOrigin;
  out.json = JSON.stringify(performance.toJSON());
  const moving = document.body.animate([{ marginLeft: '0px' }, { marginLeft: '1000px' }], 1000);
  out.before = [moving.startTime, moving.currentTime];
  await moving.ready;
  out.began = moving.startTime;
  await later();
  out.now = [moving.currentTime, document.getAnimations()[0].currentTime];
  [out.style, out.byName] = [[], []];
  for (let n = 0; n < 12; n++) { // One reading can fall into the same frame by chance.
    await new Promise((r) => setTimeout(r, 23));
    out.style.push(getComputedStyle(document.body).marginLeft);
    out.byName.push(getComputedStyle(document.body).getPropertyValue('margin-left'));
  }
  moving.currentTime = 500; // What the page sets itself is as it was set.
  moving.pause();
  out.set = [moving.currentTime, getComputedStyle(document.body).marginLeft];
  send();
})();`);
const CLOCKS = {
  'performance.toJSON()': [['origin', 'json'], 'comes with build 53'],
  'the times of an animation': [['before', 'began', 'now'], 'comes with build 53'],
  'the style of something that moves': [['style', 'byName'], 'comes with build 53'],
  'an animation that the page set itself': [['set']],
};
test('clocks inside other answers are told again', { timeout: 60000 }, async (t) => {
  const visit = await site(t, HIDDEN_CLOCKS);
  const first = await visit();
  if (old(t, first)) return;
  const again = await visit(first.source);
  const of = ({ given }, names) => names.map((name) => given[name]);
  for (const [name, [parts, todo]] of Object.entries(CLOCKS))
    await t.test(name, { todo }, () => {
      assert.deepEqual(of(again, parts), of(first, parts), tell(again.config.replay).join('\n'));
    });
});

// Three styles in a page where nothing moves, then three after a transition began, in a document of its own.
const STYLES = page(`var moves = false;
(async () => {
  const read = () => getComputedStyle(document.body).marginLeft;
  for (const font of ['serif', 'monospace', 'fantasy']) { document.body.style.fontFamily = font; getComputedStyle(document.body).fontFamily; }
  out.still = [read(), read(), read()];
  if (moves) { document.body.style.transition = 'margin-left 1s'; read(); document.body.style.marginLeft = '900px'; }
  await new Promise((r) => setTimeout(r, 100));
  out.moved = [read(), read(), read()];
  send();
})();`);
const answersOf = ({ store, config }, api) =>
  readTapes(store.get(config.tape)).flatMap(({ apis }) => apis.get(api) ?? []);
const stylesKept = (visit) => answersOf(visit, 'CSSStyleDeclaration.computed');
test('styles are kept only where something moves', { timeout: 60000 }, async (t) => {
  const still = await (await site(t, STYLES))();
  if (old(t, still)) return;
  assert.equal(stylesKept(still).length, 0);
  const svg = '<svg><rect id=r><animate attributeName=opacity from=0 to=1 dur=9s /></rect></svg>';
  await t.test('and there the animation of an SVG counts too', { todo: 'comes with build 53' }, async (t) => {
    const moving = await (await site(t, STYLES.replace('<body>', `<body>${svg}`)))();
    assert.ok(stylesKept(moving).length > 0);
  });
  await t.test('and there they are kept', { todo: 'comes with build 53' }, async (t) => {
    const moving = await (await site(t, STYLES.replace('var moves = false', 'var moves = true')))();
    assert.ok(stylesKept(moving).length > 0);
  });
});

// 53 MB within a second or two, and no two readings alike. An audio page does that, and shields change what it reads.
const BUFFERS = page(`(async () => {
  const sound = new AudioBuffer({ length: 44100, sampleRate: 44100 });
  for (let n = 0; n < 300; n++) {
    sound.getChannelData(0)[n] = n + 1;
    if (n % 10 === 9) await new Promise((r) => setTimeout(r, 25));
  }
  out.sum = sound.getChannelData(0).reduce((a, b) => a + b);
  send();
})();`);
test('hundreds of buffers at once are all kept', { timeout: 60000, todo: 'comes with build 53' }, async (t) => {
  const first = await (await site(t, BUFFERS))();
  const kinds = answersOf(first, 'AudioBuffer.getChannelData').map(({ kind }) => kind);
  assert.ok(kinds.length > 290, `${kinds.length} readings`);
  assert.equal(kinds.filter((kind) => kind === ANSWER.notKept || kind === ANSWER.digest).length, 0);
});
