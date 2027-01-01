// Instructions that ask the result of a call they have just made, and programs that cannot run.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { programOf, Ref, vmOf } from './analysis.js';
import { skip as noCore } from './built-core.js';
import { skip as noHook } from './hook.js';
import { checkedOn } from './made-up-runs.js';

const skip = noHook || noCore;

// Counts the numbers from 9 down to 1 that were in the set, and takes them out of it. `delete` changes the set, so it
// is a call of the program and no question of the interpreter.
const SOURCE = `(function (code, seen) {
  const r = [0, 9, 0];
  let i = 0;
  while (true) {
    switch (code[i++]) {
      case 0: if (seen.delete(r[code[i++]])) i += 2; break;
      case 1: i = code[i]; break;
      case 2: r[code[i]] = r[code[i]] + code[i + 1]; i += 2; break;
      case 3: if (r[code[i]]) i = code[i + 1]; else i += 2; break;
      case 4: return r[code[i]] * 7;
    }
  }
})([0, 1, 1, 7, 2, 0, 1, 2, 1, -1, 3, 1, 0, 4, 0], new Set([2, 3, 5, 7]))`;

test('the call stands before the branch that asks for its result', { skip }, async () => {
  const [records] = await traceOf(SOURCE);
  const found = await vmOf(records);
  const { code, params } = programOf(found);
  assert.doesNotMatch(code, /result\d/);
  const [, name] = /(\w+) = \w+\.delete\(/.exec(code) ?? [];
  assert.ok(name, code);
  assert.match(code, new RegExp(`if \\(!?${name}\\)`));
  // The program with other numbers in the set.
  const stop = (why) => assert.fail(`stopped: ${why}`);
  const vm = new Function('stopped', 'unexplained', `return (${code})`)(stop, stop);
  const start = (set) => params.map(({ value }) => (typeof value === 'number' ? value : set));
  assert.equal(vm(...start(new Set([1, 4, 8, 20]))), 21);
  assert.equal(vm(...start(new Set())), 0);
});

test('a program that throws where the script did not is no reading', { skip }, async () => {
  const run = { gave: 5 };
  const tried = (code) => checkedOn({ code: `function vm() { ${code} }` }, run, resultOf);
  assert.equal((await tried('return 5;')).verdict, 'same');
  const failed = await tried('return result0;');
  assert.equal(failed.verdict, 'other');
  assert.match(failed.why, /could not run/);
  assert.equal(failed.detail, 'result0 is not defined');
  const other = await tried('return 6;');
  assert.equal(other.verdict, 'other');
  assert.match(other.why, /another result/);
  // One that got its result from somewhere unseen has shown nothing. One that began with it has handed it on.
  const handed = { code: 'function vm(v) { return v; }', params: [{ name: 'v', value: 5 }] };
  const unseen = { ...run, unseen: [5] };
  assert.equal((await checkedOn(handed, unseen, resultOf)).verdict, 'stopped');
  assert.equal((await checkedOn(handed, run, resultOf)).verdict, 'same');
  const worked = { ...handed, code: 'function vm(v) { return v * 2 - 5; }' };
  assert.equal((await checkedOn(worked, unseen, resultOf)).verdict, 'same');
  const full = await checkedOn(worked, run, async (_source, how = {}) => {
    how.why = 'memory';
    return null;
  });
  assert.deepEqual([full.verdict, /more memory/.test(full.why)], ['stopped', true]);
  // A read behind the end of a list does not make it longer.
  const list = new Ref(7, 'Array', '0');
  const empty = {
    ...handed,
    code: 'function vm(v) { return v[0] === undefined && v.length === 0 ? 5 : 6; }',
    params: [{ name: 'v', value: list }],
    cells: [['7.0', undefined]],
  };
  assert.equal((await checkedOn(empty, run, resultOf)).verdict, 'same');
  // What a browser would have is missing in the test program only.
  assert.equal((await tried('return navigator.language.length;')).verdict, 'stopped');
  // A date somewhere in it is no excuse for a name that nothing defines.
  assert.equal((await tried('return Date.now() && result0;')).verdict, 'other');
});
