// `blame` opens a page in two browsers and tells the errors of both. While a site is hidden from agents, nothing of a
// frame of it may be told, nor when a shown address sends the browser on to it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { skip } from './c1-page.js';
import { desk } from './desk.js';
import { compareRuns } from '../src/blame.js';
import { isOut } from '../src/hidden-places.js';
import { Notes } from '../src/visit.js';

const HIDDEN = 'vault.localhost';
const VAULT = `<!doctype html><title>titleOfTheVault</title><script>
fetch('/askedByTheVault').catch(() => {}); throw new Error('thrownInTheVault');</script>`;
// The shown page does not spell the address, because what it says itself is its own.
const SHOP = `<!doctype html><title>shop</title><body><script>const f = document.createElement('iframe');
f.src = location.origin.replace('shop.', ['va', 'ult.'].join('')) + '/'; document.body.append(f);</script>`;
const WORDS = [HIDDEN, 'titleOfTheVault', 'askedByTheVault', 'thrownInTheVault'];

async function site(t) {
  const server = http.createServer((request, response) => {
    if (request.url === '/askedByTheVault') return request.socket.destroy(); // So that it counts as failed
    if (request.url === '/away')
      return response.writeHead(302, { location: `http://${HIDDEN}:${server.address().port}/` }).end();
    response.setHeader('content-type', 'text/html');
    return response.end(request.headers.host.startsWith(HIDDEN) ? VAULT : SHOP);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://shop.localhost:${server.address().port}`;
}
async function told(t, address, hidden) {
  const { call, dir } = desk(t, { typed: true, mask: false });
  const profile = path.join(dir, 'data/profile');
  fs.mkdirSync(profile, { recursive: true });
  fs.writeFileSync(path.join(profile, 'C1 agents.json'), JSON.stringify({ level: 'read', sites: [], hidden }));
  const answer = JSON.stringify(await call('blame', { url: address, seconds: 1, headless: true }));
  return WORDS.filter((word) => answer.includes(word));
}

for (const [name, at] of [
  ['a frame of a hidden site', '/'],
  ['a hidden site that a shown address leads to', '/away'],
])
  test(`blame tells an agent nothing of ${name}`, { skip, timeout: 100_000 }, async (t) => {
    const address = `${await site(t)}${at}`;
    const all = await told(t, address, []);
    assert.ok(all.includes('thrownInTheVault'), `told without hiding: ${all}`);
    assert.deepEqual(await told(t, address, [HIDDEN]), []);
  });

test('a hidden address is refused before anything is opened', async (t) => {
  await assert.rejects(told(t, `http://${HIDDEN}:1/`, [HIDDEN]), /hidden from agents/);
});

// The messages of the debugging interface, for what the pages above do not do.
const SHOP_URL = 'https://shop.example/';
const PAGE = { title: 'shop', text: ['hello'], finished: false, page_height: 900 };
function seen(hidden, ...messages) {
  const notes = new Notes();
  notes.page = 'TOP';
  const hear = (method, params, session = 's') => notes.hear(method, params, session);
  hear('Target.attachedToTarget', {
    sessionId: 's',
    targetInfo: { type: 'page', targetId: 'TOP', url: 'about:blank' },
  });
  hear('Network.requestWillBeSent', asked('1', SHOP_URL, 'TOP'));
  hear('Page.frameNavigated', { frame: { id: 'TOP', url: SHOP_URL, securityOrigin: 'https://shop.example' } });
  hear('Runtime.executionContextCreated', { context: { id: 1, auxData: { frameId: 'TOP' } } });
  for (const message of messages) hear(...message);
  return notes.told(PAGE, 's', (place) => !isOut(place, hidden));
}
const asked = (requestId, url, frameId, type = 'Document') => ({ requestId, frameId, type, documentURL: url, request: { url, method: 'GET' }, timestamp: 1 }); // prettier-ignore
const thrown = (text, url, executionContextId) => ['Runtime.exceptionThrown', { exceptionDetails: { exception: { description: text }, url, executionContextId } }]; // prettier-ignore
const worker = { sessionId: 'w', targetInfo: { type: 'worker', targetId: 'W', url: 'https://vault.example/w.js' } };
const frame = [
  ['Page.frameAttached', { frameId: 'IN', parentFrameId: 'TOP' }],
  ['Page.frameNavigated', { frame: { id: 'IN', parentId: 'TOP', url: 'https://vault.example/', securityOrigin: 'https://vault.example' } }],
  ['Runtime.executionContextCreated', { context: { id: 2, auxData: { frameId: 'IN' } } }],
]; // prettier-ignore

for (const [name, messages, shown] of [
  ['an error of a script without an address in a frame', [...frame, thrown('inside', '', 2)], []],
  ['an error of the shown page beside such a frame', [...frame, thrown('own', '', 1)], ['own']],
  ['an error of which nobody knows the frame', [...frame, thrown('whose', '', 9)], []],
  ['an error whose text names it', [thrown('Blocked a frame with origin "https://vault.example" here', SHOP_URL, 1)], []],
  ['an error in a worker', [['Target.attachedToTarget', worker], [...thrown('inside', ''), 'w']], []],
])
  test(`left out and counted: ${name}`, () => {
    const texts = (run) => run.errors.map((e) => e.text);
    const all = seen([], ...messages);
    assert.equal(all.errors.length, 1);
    assert.deepEqual([all.left_out, all.title, all.finished], [undefined, 'shop', false]);
    const told = seen(['vault.example'], ...messages);
    assert.deepEqual(texts(told), shown);
    assert.ok(shown.length || told.left_out > 0);
    assert.ok(!JSON.stringify(told).includes('vault'));
  }); // prettier-ignore

test('a frame or worker that died is left out, and with it that the page did not finish', () => {
  const died = ['Target.targetCrashed', { targetId: 'W' }];
  const crashed = [['Target.attachedToTarget', worker], died];
  assert.deepEqual(seen([], ...crashed).died, ['a worker']);
  const told = seen(['vault.example'], ...crashed);
  assert.deepEqual([told.died, told.finished, told.left_out], [[], undefined, 1]);
});

test('a request that was sent on to it is left out, and the page around it is not', () => {
  const failed = ['Network.loadingFailed', { requestId: '2', errorText: 'net::ERR_FAILED' }];
  const sentOn = [
    ['Network.requestWillBeSent', asked('2', `${SHOP_URL}pixel`, 'TOP', 'Image')],
    ['Network.requestWillBeSent', asked('2', 'https://vault.example/pixel', 'TOP', 'Image')],
    ['Network.requestWillBeSent', asked('2', `${SHOP_URL}back`, 'TOP', 'Image')],
    failed,
  ];
  assert.equal(seen([], ...sentOn).failed.length, 1);
  const told = seen(['vault.example'], ...sentOn);
  assert.deepEqual([told.failed, told.requests, told.title, told.left_out], [[], 1, 'shop', 1]);
});

test('nobody is blamed when something was left out', () => {
  const run = (more) => ({ browser: 'Chrome/1', recorded: true, finished: true, title: 'shop', text: [], errors: [], failed: [], died: [], requests: 1, left_out: 2, ...more }); // prettier-ignore
  const error = { errors: [{ text: 'x is null', url: SHOP_URL }] };
  const answers = [
    [[run(), run()], [run(), run()]],
    [[run(), run()], [run(error), run(error)]],
    [[run(error), run(error)], [run(error), run(error)]],
  ].map(([plain, c1]) => compareRuns(SHOP_URL, plain, c1)); // prettier-ignore
  for (const { answer, left_out: n, left_out_are: what } of answers) {
    assert.match(answer, /left out/);
    assert.doesNotMatch(answer, /points to|come from the site|Nothing differed/);
    assert.equal(n, 8);
    assert.match(what, /hidden from agents/);
  }
});

test('a number that was left out is not called the same', () => {
  const run = (more) => ({ browser: 'Chrome/1', recorded: true, title: 'shop', text: [], errors: [], failed: [], died: [], requests: 1, ...more }); // prettier-ignore
  const rowsOf = (plain, c1) =>
    Object.fromEntries(compareRuns(SHOP_URL, [plain], [c1]).measured.map(({ what, ...row }) => [what, row]));
  const left = rowsOf(run({ left_out: 1 }), run({ left_out: 1 }));
  assert.equal(left.load_ms.differs, undefined);
  assert.match(left.load_ms.missing, /not compared/);
  assert.deepEqual(left.requests, { plain: [1], c1: [1], differs: false });
  assert.equal(rowsOf(run({ load_ms: 90 }), run()).load_ms.differs, undefined, 'known in one browser only');
  assert.equal(rowsOf(run({ load_ms: 90 }), run({ load_ms: 95 })).load_ms.differs, false);
});
