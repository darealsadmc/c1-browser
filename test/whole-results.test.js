// A decompiled program is only called right when its whole result was compared, its length first. Where the recording
// does not hold all of it, the answer says how far it is the same. The same for fields and tables.
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { answerOf } from '../src/code-answer.js';
import { judged, rulesOf } from '../src/code-check.js';
import { tryOnRecorded } from '../src/recorded-result.js';
import { Ref } from '../src/shadow.js';
import { compareModules } from '../src/wasm-compare.js';
import { readModule } from '../src/wasm-module.js';
import { buildModule } from './wasm-build.js';

const numbers = (n) => Array.from({ length: n }, (_, i) => i % 251);
const entries = (list, id = 7) => list.map((v, i) => [`${id}.${i}`, v]);
// What is said of a program that gives `made`, for a run that gave `gave` and left `cells`.
async function verdictOf(gave, cells, made) {
  const lifted = {
    steps: [{ at: 1, run: 0, stretches: [{ reads: [], effects: [], aside: cells, calls: [] }] }],
    globals: new Map(),
  };
  const code = `function vm() { return ${JSON.stringify(made)}; }`;
  const run = { index: 0, from: 0, until: 9, gave, outputs: new Map() };
  const runs = async (source) => JSON.parse(vm.runInNewContext(source));
  return tryOnRecorded({ code, params: [], initial: { cells: new Map() } }, lifted, run, runs);
}

test('a list is compared whole, its length first', async () => {
  for (const n of [0, 3, 10, 3000]) {
    const said = async (made) => {
      const cells = [['7.length', n], ...entries(numbers(n))];
      return (await verdictOf(new Ref(7, 'Array', '0'), cells, made)).verdict;
    };
    assert.equal(await said(numbers(n)), 'same');
    assert.equal(await said(numbers(n + 5)), 'other', `${n} and five more`);
    if (!n) continue;
    assert.equal(await said(numbers(n - 1)), 'other', `${n} but the last`);
    assert.equal(await said(numbers(n).with(-1, 999)), 'other', `${n} with another at the end`);
  }
});

test('a list that is not whole in the recording is never called the same', async () => {
  const list = new Ref(7, 'Array', '3000');
  const { verdict, why, detail } = await verdictOf(list, entries(numbers(2000)), numbers(3000));
  assert.equal(verdict, 'stopped');
  assert.match(why, /as far as the recording goes/);
  assert.match(detail, /the same up to entry 2000 of 3000/);
  assert.equal((await verdictOf(list, entries(numbers(2000)), numbers(3000).with(1500, 999))).verdict, 'other');
  const holes = entries(numbers(3000)).filter((_, i) => i !== 40);
  assert.match((await verdictOf(list, holes, numbers(3000))).detail, /up to entry 40 of 3000/);
});

test('without a recorded length more entries are neither right nor wrong', async () => {
  const [list, cells] = [new Ref(7, 'Array', '0'), entries(numbers(10))];
  assert.equal((await verdictOf(list, cells, numbers(10))).verdict, 'same');
  const { verdict, detail } = await verdictOf(list, cells, numbers(15));
  assert.equal(verdict, 'stopped');
  assert.match(detail, /length is 15/);
  assert.equal((await verdictOf(list, cells, numbers(9))).verdict, 'other');
});

test('lists in lists and long texts are compared as far as they are known', async () => {
  const deep = [[[[[1, 2]]]]];
  const cells = [0, 1, 2, 3].map((n) => [`${n}.0`, new Ref(n + 1, 'Array', '1')]);
  cells.push(['4.0', 1], ['4.1', 2]);
  const inner = cells.with(3, ['3.0', new Ref(4, 'Array', '2')]);
  assert.equal((await verdictOf(new Ref(0, 'Array', '1'), inner, deep)).verdict, 'same');
  assert.equal((await verdictOf(new Ref(0, 'Array', '1'), inner, [[[[[1, 3]]]]])).verdict, 'other');
  const text = Object.assign(new Ref(9, 'text', 'x'.repeat(1024)), { length: 3000 });
  assert.match((await verdictOf(text, [], 'x'.repeat(3000))).detail, /up to character 1024 of 3000/);
  assert.equal((await verdictOf(text, [], 'x'.repeat(2999))).verdict, 'other');
});

const fields = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`f${i}`, i]));
test('check_code looks at all fields, and says how many were not kept', () => {
  const said = (kept, value) => {
    const rules = rulesOf([kept, kept, kept]);
    const answers = { first: { value: JSON.stringify(value) }, again: { value: JSON.stringify(value) } };
    const found = [{ input: 'x', answers, wrong: judged('x'.repeat(50), answers, rules), recording: '1', event: 1 }];
    return answerOf(found, { has: ['decode'], rules, seen: [] }).checks.find((c) => c.check === 'same_fields');
  };
  const { f290: _, ...without } = fields(300);
  assert.equal(said(fields(300), without).failed, 1);
  assert.deepEqual(said(fields(300), { first: 1, ...fields(300) }), { check: 'same_fields', failed: 0 });
  assert.match(said(fields(5100), fields(5100)).note, /100 more fields were not kept/);
});

test('a WASM function is not the same when the last byte of its table is another one', () => {
  const build = (other) => {
    const table = Uint8Array.from({ length: 20_000 }, (_, i) => (i === other ? 200 : i % 100));
    const code = 'local.get 0; i32.load8_u offset=2048; i32.const 13; i32.mul';
    const look = { name: 'look', params: 'i32', results: 'i32', code };
    return readModule(buildModule({ memory: 1, data: [[2048, table]], functions: [look] }));
  };
  const stateWith = (other) => compareModules(build(-1), build(other)).pairs[0].state;
  assert.deepEqual([-1, 5000, 19_999].map(stateWith), ['same', 'changed', 'changed']);
});
