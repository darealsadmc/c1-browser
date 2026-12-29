// Which event of a recording a mark stands on, and which mark counts.
import assert from 'node:assert/strict';
import test from 'node:test';
import { KnownMarks, wordsOf } from '../src/known-marks.js';
import { markedAs } from '../src/name-lines.js';

const T = 1_800_000_000_000;
const call = { id: 1, kind: 'take', name: 'Screen.width', at: T, mark: [12, 3, 77] };
const send = (id, ms) => ({ id, kind: 'send', url: 'https://shop.example/event', at: T + ms });
let made = 0;
const mark = (item, more) => ({ id: `m${++made}`, on: item.script ? item : markedAs(item), color: 'red', text: '', person: true, created: new Date(T + made).toISOString(), ...more }); // prettier-ignore

test('the newest mark counts, and an empty one takes it away', () => {
  const marks = [mark(call, { text: 'first' }), mark(call, { color: 'blue', text: 'second' })];
  const known = new KnownMarks(marks.toReversed());
  assert.ok(known.add([call]));
  assert.equal(wordsOf(known.of(1)), 'blue second');
  const empty = new KnownMarks([...marks, mark(call, { color: '' })]);
  empty.add([call]);
  assert.deepEqual([empty.of(1), empty.all()], [[], []]);
});

test('an agent does not replace the mark of a person', () => {
  const known = new KnownMarks([
    mark(call, { text: 'mine' }),
    mark(call, { color: '', text: 'of an agent', person: false }),
  ]);
  known.add([call]);
  assert.equal(wordsOf(known.of(1)), 'red mine\nof an agent');
});

test('of several equal requests the nearest has the mark, also when it comes later', () => {
  const known = new KnownMarks([mark(send(0, 1000))]);
  known.add([send(1, 0)]);
  assert.equal(known.of(1).length, 1);
  known.add([send(2, 1002), send(3, 2000)]);
  assert.deepEqual(known.all().map(([id]) => id), [2]); // prettier-ignore
  assert.ok(!new KnownMarks([mark(send(0, 1000))]).add([send(1, 9000)]));
});

test('two equal requests can each have a mark', () => {
  const [a, b] = [send(1, 0), send(2, 300)];
  const known = new KnownMarks([mark(a, { text: 'a' }), mark(b, { text: 'b' })]);
  known.add([a, b]);
  assert.deepEqual([known.of(1)[0].text, known.of(2)[0].text], ['a', 'b']);
});

test('a script is known by its text', () => {
  const known = new KnownMarks([mark({ script: 'a'.repeat(64) }, { text: 'the VM' })]);
  assert.ok(known.hasScripts);
  assert.equal(known.ofScript('a'.repeat(64))[0].text, 'the VM');
  assert.deepEqual(known.ofScript('b'.repeat(64)), []);
});
