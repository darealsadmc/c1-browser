// The browser can send one request of a page twice, with the same number both times. Both come from the script that
// asked, also when the recording is read without saving it, as the C1 page and the agents do.
import assert from 'node:assert/strict';
import test from 'node:test';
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
