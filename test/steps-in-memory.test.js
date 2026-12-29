// The steps of a long trace are in memory once, however many readers ask for them.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stepsOf } from '../src/shadow.js';

const recordsOf = (...pieces) => [
  { kind: 'FunctionCode', fields: { value: '{}' } },
  ...pieces.map((bytes) => ({ kind: 'Steps', fields: { value: Buffer.from(bytes) } })),
];

test('steps are put together once, and the records are views of them', () => {
  const records = recordsOf([1, 2, 3], [], [4], [5, 6]);
  const whole = stepsOf(records);
  assert.deepEqual([...whole], [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(
    records.slice(1).map((r) => [...r.fields.value]),
    [[1, 2, 3], [], [4], [5, 6]],
  );
  assert.ok(records.slice(1).every((r) => r.fields.value.buffer === whole.buffer));
  const again = stepsOf([...records, { kind: 'ScriptCompiled', fields: {} }]);
  assert.deepEqual([...again], [...whole]);
  assert.deepEqual([again.buffer, again.byteOffset], [whole.buffer, whole.byteOffset]);
});

test('a part of the records, or none, gives only its own steps', () => {
  const records = recordsOf([1, 2], [3], [4, 5]);
  stepsOf(records);
  assert.deepEqual([...stepsOf(records.slice(2))], [3, 4, 5]);
  assert.deepEqual([...stepsOf([records[1], records[3]])], [1, 2, 4, 5]);
  assert.deepEqual([...stepsOf([records[3], records[1]])], [4, 5, 1, 2]);
  assert.deepEqual([...stepsOf(recordsOf())], []);
});
