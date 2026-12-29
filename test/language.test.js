// The examples behind the map of the language: whether each can show anything, and whether it is about what it says.
// The marks themselves are made by bench/language/index.js.
import assert from 'node:assert/strict';
import test from 'node:test';
import { bytecodes, functions, isHere } from '../bench/language/build.js';
import { BYTECODES } from '../bench/language/bytecodes.js';
import { FUNCTIONS } from '../bench/language/functions.js';
import { answerOf, faultOf, hostOf } from '../bench/language/host.js';
import { measure } from '../bench/language/measure.js';
import { Shadow, stepsOf } from '../src/shadow.js';
import { traceOf } from '../src/step-traces.js';

const skip = !isHere && 'the build and its V8 test program are not here';
const operations = (list) => list.map(([of, code, ...inputs]) => ({ of, code, inputs }));
const namesIn = (of) => of.split(/ (?=[A-Z])/);

test('each example gives different answers, so that a constant cannot pass', () => {
  for (const operation of operations([...FUNCTIONS, ...BYTECODES])) {
    assert.equal(faultOf(operation), null, `${operation.of}: ${operation.code}`);
  }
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
  const some = operations(BYTECODES).filter((_, n) => n % 8 === 0);
  for (const operation of some) {
    const ran = new Set();
    for (const which of [0, 2]) {
      const [records] = await traceOf(hostOf([operation], which).script);
      new Shadow(records, { at: (step, frame, { name }) => ran.add(name) }).run(stepsOf(records));
    }
    for (const name of namesIn(operation.of)) assert.ok(ran.has(name), `${name} in ${operation.code}`);
  }
});

test('a mark tells what is exact from what is not', { skip }, async () => {
  const marks = await measure([
    { of: 'exact', code: 'x * 3 + y', inputs: [[1, 2], [3, 5], [7, 11], [13, 17]] }, // prettier-ignore
    // The answer depends on something that is no input: whoever writes the recorded one down is not exact.
    { of: 'hidden', code: '(globalThis.hidden = (globalThis.hidden ?? 0) + 1, x)', inputs: [[1], [2], [3], [4]] },
  ]);
  assert.equal(marks.get('exact').mark, 'exact');
  assert.equal(answerOf({ code: 'x * 3 + y' }, [7, 11]), 32);
  assert.ok(marks.has('hidden'));
});
