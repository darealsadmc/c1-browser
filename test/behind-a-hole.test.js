// Where a trace has a hole, the reader begins again at the next place that fits. The trace here is written by hand, so
// each byte of it is known, and no V8 is needed.
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import test from 'node:test';
import { StepCheck } from '../src/step-check.js';

// Function 5: `LdaZero; Return`
const code = { params: 1, length: 2, code: [[0, 'LdaZero'], [1, 'Return']], constants: [] }; // prettier-ignore
const records = [
  {
    kind: 'FunctionCode',
    fields: { object: 5, script: 1, function: 0, end: 9, name: 'f', value: JSON.stringify(code) },
  },
];
const word = (text) => [text.length, ...Buffer.from(text, 'latin1')];
const object = (id, what, about) => [3, 0, id, ...word(what), ...word(about)];
const text = (id, letters) => [3, 1, id, letters.length, letters.length, ...Buffer.from(letters, 'latin1')];
const [ENTER, STEP, LEAVE] = [1, 0, 4 + 2];
const given = (id) => [7, id]; // The value of `this`: an object
const call = (...value) => [ENTER, 5, 1, ...value, STEP, STEP, LEAVE];
const BROKEN = [ENTER, 99]; // A function that nobody knows

const read = (bytes) => new StepCheck(records, Buffer.from(bytes)).run(bytes.length, { goesOn: true }).end();

test('descriptions of objects do not hide the place where a reader can begin again', () => {
  const before = call(0);
  const described = [...object(8, 'object', 'Object'), ...call(...given(8))];
  const behind = [...call(0), ...described, ...described];
  const { holes, steps, stretches } = read([...before, ...BROKEN, ...behind]);
  const from = before.length;
  assert.deepEqual(holes.map(({ from, to }) => [from, to]), [[from, from + BROKEN.length]]); // prettier-ignore
  assert.deepEqual([steps, stretches], [8, 4]);
});

test('neither do descriptions of texts', () => {
  const behind = [...call(0), ...text(3, 'name'), ...call(6, 3)];
  const { holes, steps } = read([...BROKEN, ...behind]);
  assert.deepEqual([holes.length, holes[0].to, steps], [1, BROKEN.length, 4]);
});
