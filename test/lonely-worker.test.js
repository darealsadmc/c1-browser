// A worker of which the recording does not say to which page it belongs. What it read has to be in the answers, or the
// answers have to say that something is left out.
import assert from 'node:assert/strict';
import test from 'node:test';
import { desk } from './desk.js';
import { Site } from './shop.js';

const WHERE = { process: 77, stream: 5, realm: 1 };
const url = 'https://shop.example/w.js';

function recorded(cores) {
  const site = new Site('https://shop.example/');
  const line = site.script('https://shop.example/a.js', 'function look(){return 1}');
  site.read(line(1), 'Screen', 'get width', 1920);
  site.add('StreamBegin', { type: 'worker' }, { ...WHERE, realm: 0 });
  site.add('RealmBegin', { url }, WHERE);
  site.add('ScriptCompiled', { script: 1, type: 0, url, source: 'inside()', line: 0, column: 0 }, WHERE);
  const stack = [{ script: 1, line: 1, column: 1 }];
  const read = { api: 'WorkerNavigator', name: 'get hardwareConcurrency', value: cores, count: 1, total: 1, stack };
  return site.add('ApiCall', read, WHERE).end();
}
const isTold = (answer) => /hardwareConcurrency/.test(JSON.stringify(answer)) || !!answer.left_out;

test('events has the reading', async (t) => {
  const { call, file } = desk(t);
  assert.ok(isTold(await call('events', { recording: file('a.c1rec', recorded(4)) })));
});

test('compare tells another answer in the worker', async (t) => {
  const { call, file } = desk(t);
  const [a, b] = [4, 8].map((cores) => file(`${cores}.c1rec`, recorded(cores)));
  assert.equal((await call('compare', { a, b })).reads.other_values.total, 1);
});

const REST = { slice: { view: 'apis' }, probe_map: {}, execution: { how: 'stacks' } };
for (const [verb, given] of Object.entries(REST)) {
  test(`${verb} has the reading`, async (t) => {
    const { call, file } = desk(t);
    const answer = await call(verb, { recording: file('a.c1rec', recorded(4)), ...given });
    assert.match(JSON.stringify(answer), /hardwareConcurrency/);
    assert.equal(answer.left_out, undefined);
  });
  test(`${verb} of one page leaves it out and says so`, async (t) => {
    const { call, file } = desk(t);
    const answer = await call(verb, { recording: file('a.c1rec', recorded(4)), ...given, page: 1 });
    assert.doesNotMatch(JSON.stringify(answer), /hardwareConcurrency/);
    assert.equal(answer.left_out, 1);
    assert.match(answer.left_out_are, /no known page/);
  });
}

// A worker that compiles the same code twice, with another key in it.
function compiled() {
  const site = new Site('https://shop.example/');
  site.add('StreamBegin', { type: 'worker' }, { ...WHERE, realm: 0 });
  site.add('RealmBegin', { url }, WHERE);
  for (const script of [1, 2])
    site.add('ScriptCompiled', { script, type: 0, url, source: `use('key ${script}')`, line: 0, column: 0 }, WHERE);
  return site.end();
}
test('variants has code that only such a worker compiled, or says that it is left out', async (t) => {
  const { call, file } = desk(t);
  const recording = file('a.c1rec', compiled());
  assert.equal((await call('variants', { recording })).total, 1);
  const { total, left_out: left, left_out_are: are } = await call('variants', { recording, page: 1 });
  assert.deepEqual([total, left], [0, 2]);
  assert.match(are, /^scripts of no known page/);
});
