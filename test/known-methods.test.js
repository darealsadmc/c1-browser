// A call instruction that looks whether the method is there and passes a list to `.call()`: the code says
// `Math.imul(a, b)`, but only for what the language always has.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { withoutKnownMethods } from '../src/known-methods.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const script =
  ({ before = '', object, name, given, otherwise = 'throw 1' }) =>
  (x) => `(function (x) {
  const t = 'hello', own = { twice: (v) => v * 2, last(v) { return v - this.by; }, by: 3 };
  const c = [0, 1, 2, 7, 3, 0, 1, 2, 5, 3, 0, 1, 2, 9, 3, 4], r = [x, 0, 0];
  let p = 0;
  ${before}
  for (;;) switch (c[p++]) {
    case 0: r[1] = ${object}; r[2] = r[1]['${name}']; break;
    case 1: { const f = r[2]; if (f) r[0] = f.call(r[1], ...[${given}]); else ${otherwise}; break; }
    case 2: r[0] = r[0] + c[p++] | 0; break;
    case 3: r[0] = r[0] ^ 85; break;
    case 4: return r[0];
  }
})(${x})`;
const read = async (make) => {
  const choice = await chooseVm((await traceOf(make(6)))[0], resultOf);
  const { lifted, explained } = choice.chosen;
  const { code, params } = decompile(lifted, explained);
  const vm = new Function('stopped', `return ${code}`)((why) => {
    throw new Error(`stopped: ${why}`);
  });
  const run = (x) => vm(...params.map(({ value }) => (value === 6 ? x : value)));
  return { reading: readingOf(choice), code, run };
};
const isRight = (make, { code, run }) => {
  for (const x of [6, 0, -7, 1e6]) assert.equal(run(x), (0, eval)(make(x)), `${x}\n${code}`);
};

const ALWAYS = {
  'Math.imul': { object: 'Math', name: 'imul', given: 'r[0], 16777619', says: /Math\.imul\(r0, 0x1000193\)/ },
  'Math.max with three': { object: 'Math', name: 'max', given: 'r[0], 4, x', says: /Math\.max\(r0, 4, \w+\)/ },
  'charCodeAt of a text': { object: 't', name: 'charCodeAt', given: 'r[0] & 3', says: /\.charCodeAt\(r0 & 3\)/ },
};
for (const [name, { says, ...form }] of Object.entries(ALWAYS))
  test(`a check whether ${name} is there is left out`, { skip }, async () => {
    const make = script(form);
    const vm = await read(make);
    assert.match(vm.code, says);
    assert.doesNotMatch(vm.code, /\.call\(|stopped|if \(/, vm.code);
    assert.match(vm.code, /left out: \d+ checks? of the interpreter/);
    isRight(make, vm);
  });

test('a method that Node has and no browser is still asked for', { skip }, async (t) => {
  const form = { object: 'Error', name: 'prepareStackTrace', given: 'r[0]', otherwise: 'r[0] = r[0] + 9 | 0' };
  const vm = await read(script(form));
  assert.doesNotMatch(vm.code, /left out/, vm.code);
  const { prepareStackTrace } = Error;
  t.after(() => (Error.prepareStackTrace = prepareStackTrace));
  delete Error.prepareStackTrace; // As in the engine that made the recording
  isRight(script(form), vm);
});

test('a method of the script itself is still asked for', { skip }, async () => {
  for (const name of ['twice', 'last']) {
    const make = script({ object: 'own', name, given: 'r[0]' });
    const { code } = await read(make);
    assert.doesNotMatch(code, /left out/, code);
  }
});

test('a method that the language does not have goes the other way', { skip }, async () => {
  const make = script({ object: 'Math', name: 'imull', given: 'r[0]', otherwise: 'r[0] = r[0] * 3 | 0' });
  const vm = await read(make);
  assert.doesNotMatch(vm.code, /imull\(/, vm.code);
  isRight(make, vm);
});

test('a question for a property that throws when it is read stays', () => {
  for (const name of ['caller', 'arguments']) {
    const end = { test: ['cell', ['global', 'Array'], ['num', name]], yes: { go: '1' }, no: { go: '2' } };
    const blocks = [{ id: '0', pc: 0, body: [], end }];
    const known = { places: { changes: () => false }, isText: () => false, leave: () => assert.fail(name) };
    assert.equal(withoutKnownMethods(blocks, known), false);
    assert.deepEqual(blocks[0].end, end);
  }
});
