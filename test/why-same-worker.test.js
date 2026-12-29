// Two workers can run the same file. Each has its own starter, and `why` names it as a fact.
import assert from 'node:assert/strict';
import test from 'node:test';
import { desk } from './desk.js';
import { Recording } from './write-recording.js';

const WORKER = 'https://shop.example/w.js';
const PAGE = { url: 'https://shop.example/', origin: 'https://shop.example', frame: 'F1', top: 'F1', path: '0' };

// Each start: [function on a line of its own, the event that led to it]. Its worker reads one thing.
function visit(starts, { isLate = false } = {}) {
  const recording = new Recording();
  const add = (kind, fields, stream, realm = 1) => recording.add(kind, fields, { process: 7, stream, realm });
  add('StreamBegin', { type: 'page' }, 1);
  add('RealmBegin', PAGE, 1);
  const source = starts.map(([name]) => `function ${name}() { new Worker('w.js'); }`).join('\n');
  add('ScriptCompiled', { script: 1, type: 0, url: 'https://shop.example/a.js', source, line: 0, column: 0 }, 1);
  starts.forEach(([name], n) =>
    add(
      'FunctionSeen',
      {
        script: 1,
        line: n + 1,
        column: 1,
        name,
        offset: source.indexOf(`function ${name}`),
        end: source.indexOf(`function ${name}`) + 20,
      },
      1,
    ),
  );
  const start = ([, event], n) => {
    add('Cause', { task: n + 1, type: 2, name: event, cause: 0, stack: [] }, 1);
    const stack = [{ script: 1, line: n + 1, column: 1 }];
    add('RequestStart', { url: WORKER, cause: n + 1, stack }, 1);
  };
  const work = (n) => {
    const stream = n + 2;
    add('StreamBegin', { type: 'worker' }, stream);
    add('RealmBegin', { url: WORKER, origin: PAGE.origin }, stream);
    add('ScriptCompiled', { script: 1, type: 0, url: WORKER, source: 'work()', line: 0, column: 0 }, stream);
    add('Cause', { task: 1, type: 7, name: '', cause: 0, script: 1, stack: [] }, stream);
    const read = {
      api: 'Navigator',
      name: 'get language',
      value: `word ${n}`,
      valueKind: 'string',
      count: 1,
      total: 1,
    };
    add('ApiCall', { ...read, cause: 1, stack: [{ script: 1, line: 1, column: 1 }] }, stream);
  };
  starts.forEach((s, n) => {
    start(s, n);
    if (!isLate) work(n);
  });
  if (isLate) starts.forEach((_, n) => work(n));
  return recording.bytes;
}
// What `why` says of the reading in each worker, as far as it names a starter.
async function startersOf(t, bytes) {
  const { call, file } = desk(t, { typed: false, mask: false });
  const recording = file('visit.c1rec', bytes);
  const { events } = await call('events', { recording });
  const told = [];
  for (const { event, what } of events) {
    const { because } = await call('why', { recording, event });
    told[/word (\d)/.exec(what)[1]] = because
      .filter((b) => b.what === 'started the worker')
      .map((b) => b.who.split(' ')[0]);
  }
  return told;
}
const STARTS = [
  ['byClick', 'click'],
  ['atLoad', 'load'],
];

test('one worker has the starter it had', async (t) => {
  assert.deepEqual(await startersOf(t, visit(STARTS.slice(0, 1))), [['byClick']]);
});

for (const isLate of [false, true])
  test(`two workers of one file, ${isLate ? 'both started first' : 'one after the other'}`, async (t) => {
    const told = await startersOf(t, visit(STARTS, { isLate }));
    // Right, or nobody named.
    const wrong = told.filter(([name], n) => name && name !== STARTS[n][0]);
    assert.deepEqual(wrong, [], JSON.stringify(told));
  });
