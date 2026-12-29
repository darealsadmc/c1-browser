// The browser can send one request of a page twice, with the same number both times. Both come from the script that
// asked, also when the recording is read without saving it, as the C1 page and the agents do.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Session } from '../src/session.js';
import { desk } from './desk.js';
import { Site } from './shop.js';

const URL = 'https://cdn.example/lib.js';
const NETWORK = { process: 4294967295, stream: 1, realm: 0 }; // As in shop.js

// sooner: how many of the two the network recorded before the page's own record of the request arrived.
function twice(sooner = 0) {
  const site = new Site();
  const line = site.script('https://shop.example/a.js', 'function look(){}');
  const steps = [50, 51].map((task) => () => {
    site.add('NetworkRequest', { task, request: 'R.1', process: 7, url: URL, method: 'GET' }, NETWORK);
    site.add('NetworkResponse', { task, result: 200 }, NETWORK);
    site.add('NetworkEnd', { task, result: 0, total: 0, count: 0 }, NETWORK);
  });
  steps.splice(sooner, 0, () => site.add('RequestStart', { name: 'R.1', url: URL, frame: 'FRAME1', stack: line(1) }));
  for (const step of steps) step();
  return site.end();
}
// Read while it is written, as in the open browser.
function sentLive(bytes, size) {
  const session = new Session();
  for (let at = 0; at < bytes.length; at += size) session.feed(bytes.subarray(at, at + size));
  return session.items.filter((i) => i.kind === 'send');
}
async function askers(call, where) {
  const { events } = await call('events', { ...where, kind: 'send' });
  return events.map((e) => String(e.who).split(' ')[0]);
}

test('a saved session names the script for both', async (t) => {
  const { call, file, save } = desk(t);
  assert.deepEqual(await askers(call, { id: save(file('a.c1rec', twice())) }), ['look', 'look']);
});
test('a recording that is not saved does too, in whatever order the records come', async (t) => {
  const { call, file } = desk(t);
  for (const sooner of [0, 1, 2])
    assert.deepEqual(
      await askers(call, { recording: file(`${sooner}.c1rec`, twice(sooner)) }),
      ['look', 'look'],
      `${sooner} sooner`,
    );
});
test('another request without a script stays without one', async (t) => {
  const { call, file } = desk(t);
  const site = new Site();
  const line = site.script('https://shop.example/a.js', 'function look(){}');
  site.request(line(1), URL);
  site.request(undefined, URL);
  assert.deepEqual(await askers(call, { recording: file('b.c1rec', site.end()) }), ['look', 'null']);
});
test('a script that asked too long ago is not said to be none', () => {
  const site = new Site();
  const line = site.script('https://shop.example/a.js', 'function look(){}');
  site.request(line(1), URL);
  // Requests that the page answered from its memory: the network has no record of them.
  const start = (n) => ({ name: `M.${n}`, url: `${URL}?${n}`, frame: 'FRAME1', stack: line(1) });
  for (let n = 0; n < 2100; n++) site.add('RequestStart', start(n));
  site.add('NetworkRequest', { task: 50, request: 'R.1', process: 7, url: URL, method: 'GET' }, NETWORK);
  site.request(undefined, `${URL}?other`);
  const why = sentLive(site.end(), 5000).map((i) => i.why.map((w) => w.gap ?? w.what).join());
  assert.equal(why[1], 'its script asked too long ago to be known here');
  assert.match(why[2], /^no script initiator/);
});

// The network does not know the number a socket has in its page, so its script is found by the address.
const SOCKET = 'wss://live.example/s';
function sockets(add) {
  const site = new Site();
  const line = site.script('https://shop.example/a.js', 'function look(){}');
  const ask = (process) => site.add('RequestStart', { name: `S.${process}`, url: SOCKET, frame: 'FRAME1', stack: line(1) }, { process }); // prettier-ignore
  let task = 50;
  const open = (request) => {
    site.add('NetworkRequest', { task: ++task, request, process: 7, url: SOCKET }, NETWORK);
    site.add('NetworkEnd', { task, result: 0, total: 0, count: 0 }, NETWORK);
  };
  add({ ask, open });
  return site.end();
}
for (const [name, add, expected] of [
  ['a second socket to the same address', ({ ask, open }) => [ask(7), open(), open()], ['look', 'null']],
  ['one after a socket whose number is known', ({ ask, open }) => [ask(7), open('S.7'), open()], ['look', 'null']],
  ['one that a page of another process asked for', ({ ask, open }) => [ask(17), open()], ['null']],
])
  test(`${name} does not get that script`, async (t) => {
    const { call, file, save } = desk(t);
    const bytes = sockets(add);
    assert.deepEqual(sentLive(bytes, 50).map((i) => i.who?.fn ?? 'null'), expected); // prettier-ignore
    const recorded = file('s.c1rec', bytes);
    assert.deepEqual(await askers(call, { recording: recorded }), expected);
    assert.deepEqual(await askers(call, { id: save(recorded) }), expected);
  });
