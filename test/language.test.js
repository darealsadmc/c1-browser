// The examples behind the map of the language: whether each can show anything, and whether it is about what it says.
// The marks themselves are made by bench/language/index.js.
import assert from 'node:assert/strict';
import test from 'node:test';
import { bytecodes, functions, isHere } from '../bench/language/build.js';
import { BYTECODES } from '../bench/language/bytecodes.js';
import { FUNCTIONS } from '../bench/language/functions.js';
import { answerOf, faultOf, settled } from '../bench/language/host.js';
import { bytecodesOf, measure } from '../bench/language/measure.js';
import { hasReceiver, receivers } from '../bench/language/receivers.js';

const skip = !isHere && 'the build and its V8 test program are not here';
const operations = (list) => list.map(([of, code, ...inputs]) => ({ of, code, inputs }));
const namesIn = (of) => of.split(/ (?=[A-Z])/);

test('each example can show something: its answers differ, and so does each input of the two recordings', async () => {
  const faults = [];
  for (const one of operations([...FUNCTIONS, ...BYTECODES])) {
    const fault = await faultOf(one);
    if (fault) faults.push(`${one.of}: ${one.code}: ${fault}`);
  }
  assert.deepEqual(faults, []);
  const splice = { code: '[x.splice(y, z), x]', inputs: [[[1, 2, 3], 1, 2], [[4, 5, 6], 0, 2], [[7], 0, 1], [[8, 9], 1, 1]] }; // prettier-ignore
  assert.equal(await faultOf(splice), 'z is the same in both recordings');
  const unused = { code: 'y + 1', inputs: [[0, 1], [0, 2], [0, 3], [0, 4]] }; // prettier-ignore
  assert.equal(await faultOf(unused), null, 'x is not used');
});

// A program that calls it on something else would be called exact.
test('each example gives another answer when its function is called on something else', async () => {
  const blind = [];
  const isNoticed = receivers();
  for (const one of operations(FUNCTIONS).filter(hasReceiver))
    if (!(await isNoticed(one))) blind.push(`${one.of}: ${one.code}`);
  assert.deepEqual(blind, []);
  const inputs = [[1, 5], [2, 6], [3, 7], [4, 4]]; // prettier-ignore
  const has = (code) => isNoticed({ of: 'Array.prototype.includes', code, inputs });
  assert.equal(await has('[x, 4].includes(y)'), true);
  assert.equal(await has('[[].includes(x), y]'), false);
});

test('each example is for something that this build has, and no function is there twice', { skip }, () => {
  const [codes, all] = [bytecodes(), functions()].map((names) => new Set(names));
  assert.ok(codes.size > 180 && all.size > 800, `${codes.size} bytecodes, ${all.size} functions`);
  const targets = new Set(BYTECODES.flatMap(([of]) => namesIn(of)));
  assert.deepEqual([...targets.difference(codes)], []);
  assert.deepEqual([...new Set(FUNCTIONS.map(([of]) => of)).difference(all)], []);
  assert.equal(new Set(FUNCTIONS.map(([of]) => of)).size, FUNCTIONS.length);
});

// What a VM of its own needs is taken away, or every example would seem to be about these.
test('the bytecodes that an example is for really run in it', { skip }, async () => {
  const missing = [];
  for (const operation of operations(BYTECODES)) {
    const ran = await bytecodesOf(operation);
    for (const name of namesIn(operation.of)) if (!ran.has(name)) missing.push(`${name} in ${operation.code}`);
  }
  assert.deepEqual(missing, []);
});

test('a mark tells what is exact from what is not', { skip }, async () => {
  const marks = await measure([
    { of: 'exact', code: 'x * 3 + y', inputs: [[1, 2], [3, 5], [7, 11], [13, 17]] }, // prettier-ignore
    // The answer depends on something that is no input: whoever writes the recorded one down is not exact.
    { of: 'hidden', code: '(globalThis.hidden = (globalThis.hidden ?? 0) + 1, x)', inputs: [[1], [2], [3], [4]] },
  ]);
  assert.equal(marks.get('exact').mark, 'exact');
  assert.equal(await answerOf({ code: 'x * 3 + y' }, [7, 11]), 32);
  assert.ok(marks.has('hidden'));
});

test('a promise is compared after its jobs, and what never ends or fails says so', async () => {
  assert.deepEqual(await settled(Promise.resolve(1).then((n) => n + 1)), 2);
  assert.deepEqual(await settled(Promise.reject(new Error('no'))), { rejected: 'Error: no' });
  assert.deepEqual(await settled(new Promise(() => {})), { rejected: 'its promise never ended' });
  await assert.rejects(settled(Promise.reject(Object.assign(new Error('stopped'), { isStop: true }))), /stopped/);
});
