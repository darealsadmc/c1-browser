// A decompiled program is called right when it gives what the recording holds. What the recording does not hold, and
// what the program gives beyond it, may not be passed over in silence.
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { tryOnRecorded } from '../src/recorded-result.js';
import { Ref } from '../src/shadow.js';

const [RESULT, INNER] = [7, 8];
// The verdict on a program that gives `made`, JavaScript, where the script got `gave` with these `cells`.
async function verdictOf(gave, cells, made, { reads = [], calls = [], left = [], globals = [] } = {}) {
  const lifted = {
    steps: [{ at: 1, run: 0, stretches: [{ reads, effects: [], aside: cells, calls }] }],
    globals: new Map(globals),
  };
  const program = { code: `function vm() { return ${made}; }`, params: [], initial: { cells: new Map() } };
  const run = { index: 0, from: 0, until: 9, gave, outputs: new Map(left) };
  return (await tryOnRecorded(program, lifted, run, async (code) => JSON.parse(vm.runInNewContext(code)))).verdict;
}
const list = new Ref(RESULT, 'Array', '2');
const inList = [
  [`${RESULT}.length`, 2],
  [`${RESULT}.0`, 'a'],
  [`${RESULT}.1`, 'b'],
];
const object = new Ref(RESULT, 'object', '');
const withInner = (inner) => [
  [`${RESULT}.a`, 1],
  [`${RESULT}.b`, inner],
];

test('the recorded list and the recorded object are the same', async () => {
  assert.equal(await verdictOf(list, inList, '["a", "b"]'), 'same');
  assert.equal(await verdictOf(object, withInner(2), '({ a: 1, b: 2 })'), 'same');
  assert.equal(await verdictOf(object, withInner(2), '({ a: 1, b: 3 })'), 'other');
});

for (const [name, gave, cells, made] of [
  ['a text for a list', list, inList, '"ab"'],
  ['an object for a list', list, inList, '({ 0: "a", 1: "b", length: 2 })'],
  ['one name more', object, withInner(2), '({ a: 1, b: 2, c: 3 })'],
  ['no inner object', object, withInner(new Ref(INNER, 'object', '')), '({ a: 1 })'],
  ['no function', object, withInner(new Ref(INNER, 'function', 'x')), '({ a: 1 })'],
  ['no name for undefined', object, withInner(undefined), '({ a: 1 })'],
  [
    'other entries where only the length is recorded',
    object,
    withInner(new Ref(INNER, 'Array', '5')),
    '({ a: 1, b: [1, 2, 3] })',
  ],
  [
    'bytes that are not recorded',
    object,
    withInner(new Ref(INNER, 'typed', 'Uint8Array')),
    '({ a: 1, b: new Uint8Array([9]) })',
  ],
])
  test(`a program that gives ${name} is not called the same`, async () =>
    assert.notEqual(await verdictOf(gave, cells, made), 'same'));

const bytes = new Ref(RESULT, 'typed', 'u8');
const inBytes = [
  [`${RESULT}.length`, 2],
  [`${RESULT}.0`, 1],
  [`${RESULT}.1`, 9],
];
const native = (name) => new Ref(90, 'native', name);
// [what it is, verdict, what the script got, cells, what the program gives, more]
for (const [name, verdict, ...given] of [
  ['bytes that are all recorded', 'same', bytes, inBytes, 'new Uint8Array([1, 9])'],
  ['another byte', 'other', bytes, inBytes, 'new Uint8Array([1, 8])'],
  ['a list for bytes', 'other', bytes, inBytes, '[1, 9]'],
  ['bytes of another kind', 'other', bytes, inBytes, 'new Int8Array([1, 9])'],
  ['bytes without a recorded length', 'stopped', bytes, inBytes.slice(1), 'new Uint8Array([1, 9])'],
  ['an empty list', 'same', list, [[`${RESULT}.length`, 0]], '[]'],
  ['a list with a name of its own', 'stopped', list, inList, 'Object.assign(["a", "b"], { index: 1 })'],
  ['a list without a recorded name', 'other', list, [...inList, [`${RESULT}.index`, 1]], '["a", "b"]'],
  ['a list with a hole for undefined', 'other', list, inList.with(1, [`${RESULT}.0`, undefined]), '[, "b"]'],
  ['a Map for an object', 'stopped', object, withInner(2), 'Object.assign(new Map(), { a: 1, b: 2 })'],
  ['an object of which nothing is recorded', 'stopped', object, [], '({})'],
  [
    'a function where one is recorded',
    'stopped',
    object,
    withInner(new Ref(INNER, 'function', 'x')),
    '({ a: 1, b() {} })',
  ],
  ['no object of the browser', 'other', new Ref(RESULT, 'object', 'Navigator'), [], '1'],
  ['some object for one of the browser', 'stopped', new Ref(RESULT, 'object', 'Navigator'), [], '({})'],
  ['a value that the recording has no word for', 'stopped', Symbol('unknown'), [], '1'],
  [
    'an object that holds itself',
    'same',
    object,
    withInner(object),
    '(() => { const o = { a: 1 }; o.b = o; return o; })()',
  ],
  ['a copy for the object itself', 'stopped', object, withInner(object), '({ a: 1, b: { a: 1 } })'],
  ['a missing name that was only looked for', 'same', object, withInner(2), '({ a: 1, b: 2 })', { reads: [[`${RESULT}.c`, undefined]] }], // prettier-ignore
  ['a method that every list has', 'same', list, inList, '["a", "b"]', { reads: [[`${RESULT}.push`, native('push')]] }],
  ['a list that was only read by a function', 'same', list, inList, '["a", "b"]', { calls: [{ callee: native('join'), given: [RESULT] }] }], // prettier-ignore
  ['a list that splice changed', 'stopped', list, inList, '["a", "b"]', { calls: [{ callee: native('splice'), given: [RESULT] }] }], // prettier-ignore
  ['a literal whose beginning is not recorded', 'stopped', object, withInner(2), '({ a: 1, b: 2 })', { calls: [{ f: ['fresh', 'unknown'], v: object }] }], // prettier-ignore
  ['a result beside something it left', 'stopped', 5, [['9.x', 1]], '5', { left: [['9.x', 0]] }],
  ['the function of the language that is recorded', 'same', native('floor'), [], 'Math', { globals: [[90, 'Math']] }],
  ['another object for one of the language', 'other', native('floor'), [], '({})', { globals: [[90, 'Math']] }],
])
  test(`${name}: ${verdict}`, async () => assert.equal(await verdictOf(...given), verdict));
