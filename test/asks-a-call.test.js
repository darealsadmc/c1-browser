// Instructions that ask the result of a call they have just made, and programs that cannot run.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { tryOnRecorded } from '../src/recorded-result.js';
import { Ref } from '../src/shadow.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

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
  const { chosen } = await chooseVm(records, resultOf);
  assert.ok(chosen);
  const { code, params } = decompile(chosen.lifted, chosen.explained);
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
  const [records] = await traceOf('(function () { return 5; })()');
  assert.ok(records);
  const lifted = { steps: [], globals: new Map() };
  const run = { index: 0, from: 0, until: 0, gave: 5, outputs: new Map() };
  const made = (code) => ({ code: `function vm() { ${code} }`, params: [], initial: { cells: new Map() } });
  const tried = (code) => tryOnRecorded(made(code), lifted, run, resultOf);
  assert.equal((await tried('return 5;')).verdict, 'same');
  const failed = await tried('return result0;');
  assert.equal(failed.verdict, 'other');
  assert.match(failed.why, /could not run/);
  assert.equal(failed.detail, 'result0 is not defined');
  const other = await tried('return 6;');
  assert.equal(other.verdict, 'other');
  assert.match(other.why, /another result/);
  // One that got its result from somewhere unseen has shown nothing. One that began with it has handed it on.
  const handed = { ...made('return v;'), code: 'function vm(v) { return v; }', params: [{ name: 'v', value: 5 }] };
  const unseen = { ...lifted, unseen: new Set([5]) };
  assert.equal((await tryOnRecorded(handed, unseen, run, resultOf)).verdict, 'stopped');
  assert.equal((await tryOnRecorded(handed, lifted, run, resultOf)).verdict, 'same');
  const worked = { ...handed, code: 'function vm(v) { return v * 2 - 5; }' };
  assert.equal((await tryOnRecorded(worked, unseen, run, resultOf)).verdict, 'same');
  const full = await tryOnRecorded(worked, lifted, run, async (_source, how = {}) => {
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
    initial: { cells: new Map([['7.0', undefined]]), variables: new Map() },
  };
  assert.equal((await tryOnRecorded(empty, lifted, run, resultOf)).verdict, 'same');
  // What a browser would have is missing in the test program only.
  assert.equal((await tried('return navigator.language.length;')).verdict, 'stopped');
  // A date somewhere in it is no excuse for a name that nothing defines.
  assert.equal((await tried('return Date.now() && result0;')).verdict, 'other');
});
