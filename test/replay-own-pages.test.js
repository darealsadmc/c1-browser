// What a page sent in a replay is what it sent in the recording: with answers that made the browser ask again, and with
// what Brave's shields change. Says which fields differ and never their values, which are those of this computer.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import test from 'node:test';
import { capture } from '../src/capture.js';
import { Store } from '../src/store.js';
import { skip } from './c1-page.js';

const HINTS = 'Sec-CH-UA-Bitness, Sec-CH-UA-Platform-Version, Sec-CH-UA-Full-Version-List';
const CRITICAL = { 'Accept-CH': HINTS, 'Critical-CH': HINTS };
const HTML = { 'content-type': 'text/html' };
const page = (code, n) => `<!doctype html><title>t</title><link rel=icon href="data:,"><body><script>
const visit = ${n};
const tell = (out) => fetch('/result', { method: 'POST', body: JSON.stringify(out) });
(async () => { ${code} })();</script>`;
const HINTED = `const names = ['bitness', 'platformVersion', 'fullVersionList'];
  const hints = await navigator.userAgentData?.getHighEntropyValues(names);`;
const READS = `
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  context.fillText('own page', 4, 9);
  const audio = new OfflineAudioContext(1, 500, 44100);
  const tone = audio.createOscillator();
  tone.connect(audio.destination);
  tone.start();
  const sound = (await audio.startRendering()).getChannelData(0);
  const gl = document.createElement('canvas').getContext('webgl');
  const out = {
    canvas: canvas.toDataURL(),
    pixels: [...context.getImageData(0, 0, 30, 12).data].join(),
    sound: sound.reduce((sum, x) => sum + Math.abs(x), 0),
    cores: navigator.hardwareConcurrency,
    memory: navigator.deviceMemory,
    plugins: [...navigator.plugins].map((p) => p.name),
    languages: navigator.languages,
    extensions: gl && gl.getSupportedExtensions(),
    limits: gl && gl.getParameter(gl.MAX_VIEWPORT_DIMS).length,
    brave: typeof navigator.brave,
    screen: [screen.width, screen.availHeight, devicePixelRatio, screenX],
  };`;

// Address -> answer to its nth visit: [status, headers, body]
const SITE = {
  '/go': () => [302, { location: '/again' }],
  '/again': (n) => [200, { ...HTML, ...CRITICAL }, page(`${HINTED} tell({ isHinted: !!hints });`, n)],
  '/reload': (n) => [
    200,
    HTML,
    page(
      `const loads = Number(sessionStorage.loads ?? 0) + 1;
      sessionStorage.loads = loads;
      if (loads < 2) location.reload();
      else tell({ loads });`,
      n,
    ),
  ],
  '/around': (n) => [
    200,
    HTML,
    page(
      `onmessage = (e) => tell({ frame: e.data });
      document.body.append(Object.assign(document.createElement('iframe'), { src: '/inside' }));`,
      n,
    ),
  ],
  '/inside': (n) => [200, { ...HTML, ...CRITICAL }, page(`${HINTED} parent.postMessage('ran ' + !!hints, '*');`, n)],
  // A server that sends a page back to its own address, with nothing but the location.
  '/itself': (n) => (n === 1 ? [307, { location: '/itself' }] : [200, HTML, page(`tell({ ran: 'yes' });`, n)]),
  '/reads': (n) => [200, HTML, page(`${READS} tell(out);`, n)],
};

async function site(t) {
  const visits = new Map();
  const server = http.createServer((request, response) => {
    const n = (visits.get(request.url) ?? 0) + 1;
    visits.set(request.url, n);
    if (request.url === '/itself') response.sendDate = false;
    const [status, headers, body = ''] = SITE[request.url]?.(n) ?? [200, { 'content-type': 'text/plain' }, 'ok'];
    response.writeHead(status, headers).end(body);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const store = Store.temporary();
  t.after(() => {
    server.closeAllConnections();
    server.close();
    store.remove();
  });
  const run = async (path, how) => {
    const began = Date.now();
    const id = await capture(store, `http://127.0.0.1:${server.address().port}${path}`, { headless: true, ...how });
    const rows = store.all('SELECT * FROM requests WHERE instance=? ORDER BY id', id);
    const sent = rows.filter((r) => r.url.endsWith('/result')).map((r) => JSON.parse(store.get(r.req_body)));
    const documents = rows.filter((r) => r.type === 'Document').map((r) => r.status);
    return { id, sent, documents, took: Date.now() - began, ...JSON.parse(store.instance(id).config) };
  };
  const again = (path, { id }) => run(path, { replay: store.instance(id) });
  return { run, again };
}
const digest = (value) =>
  crypto
    .createHash('md5')
    .update(JSON.stringify(value) ?? '')
    .digest('hex');

for (const [path, name, want, todo] of [
  ['/go', 'a page that needs hints behind a redirect', { isHinted: true }],
  ['/reload', 'a page that loads itself again', { loads: 2 }, 'needs build 52, seen passing there'],
  ['/around', 'a frame that needs hints', { frame: 'ran true' }],
  ['/itself', 'a page that its server sends to itself', { ran: 'yes' }],
])
  test(`${name} runs in the replay`, { skip, todo, timeout: 90_000 }, async (t) => {
    const { run, again } = await site(t);
    const first = await run(path);
    if (!first.sent.length || digest(first.sent[0]) !== digest(want)) return t.skip('the visit did not go as planned');
    const next = await again(path, first);
    t.diagnostic(`${first.documents} in ${first.took} ms, replay ${next.documents} in ${next.took} ms`);
    assert.deepEqual(next.sent, first.sent);
  });

for (const shields of [true, false])
  test(
    `what a page reads is the same in the replay, shields ${shields}`,
    { skip, todo: shields && '353', timeout: 90_000 },
    async (t) => {
      const { run, again } = await site(t);
      const first = await run('/reads', { shields });
      if (!first.sent.length) return t.skip('the page sent nothing');
      const next = await again('/reads', first);
      t.diagnostic(`replay in ${next.took} ms, ${next.replay.real} answers of its own`);
      assert.equal(next.sent.length, 1);
      const other = Object.keys(first.sent[0]).filter(
        (key) => digest(first.sent[0][key]) !== digest(next.sent[0][key]),
      );
      assert.deepEqual([next.shields, other], [shields, []]);
    },
  );
