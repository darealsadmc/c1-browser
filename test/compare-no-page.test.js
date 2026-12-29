// What a worker read whose page is not known: compare counts it, or says that it is left out.
import assert from 'node:assert/strict';
import test from 'node:test';
import { desk } from './desk.js';
import { Site } from './shop.js';

const WORKER = { process: 9, stream: 1, realm: 1 }; // No page was seen in this process
const stack = [{ script: 1, line: 1, column: 1 }];

function visit(cores, url = 'https://cdn.example/worker.js') {
  const site = new Site();
  site.read(site.script('https://cdn.example/a.js', 'function look(){return 1}')(1), 'Navigator', 'get webdriver', 0, {
    kind: 'boolean',
  });
  site.add('ScriptCompiled', { script: 1, type: 0, url, source: `${cores}`, line: 0, column: 0 }, WORKER);
  const read = { api: 'WorkerNavigator', name: 'get hardwareConcurrency', value: cores, valueKind: 'i32' };
  return site.add('ApiCall', { ...read, count: 1, total: 1, stack }, WORKER).end();
}
async function compared(t, url, input = {}) {
  const { call, file } = desk(t);
  const [a, b] = [4, 8].map((cores) => file(`${cores}.c1rec`, visit(cores, url)));
  return call('compare', { a, b, ...input });
}

test('what a worker of no known page read is compared', async (t) => {
  const { a, reads, scripts } = await compared(t);
  assert.equal(reads.other_values.total, 1);
  assert.match(reads.other_values.items[0].api, /hardwareConcurrency/);
  assert.equal(a.totals.reads, 2);
  assert.equal(scripts.changed.total, 1);
  assert.equal(a.left_out, undefined);
});

test('for one page it is left out, and the answer says so', async (t) => {
  const { a, b, reads } = await compared(t, undefined, { page_a: 1 });
  assert.equal(reads.other_values.total, 0);
  assert.deepEqual([a.left_out, b.left_out], [1, undefined]);
  assert.match(a.left_out_are, /no known page/);
});

test('the worker of an extension is no part of a site', async (t) => {
  const { a, reads } = await compared(t, 'chrome-extension://abcdefgh/worker.js');
  assert.deepEqual([a.totals.reads, reads.other_values.total], [1, 0]);
});
