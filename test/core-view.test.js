// What C1 shows of a VM is the same in Rust as in src/vm-view.js: each step, what changed between two, the history of a
// value, what it was made of and what became of it. `C1_SEED` and `C1_COUNT` choose other random programs, `C1_CASES`
// other VMs of the benchmark, by name.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { skip } from './core.js';
import { scripts } from './random-lifts.js';
import { handlersOf } from './walk-programs.js';
import { bothViews, firstDifference } from './whole-views.js';
import { caseNamed } from '../bench/benchmark/cases.js';
import { functionVms } from '../bench/function-vms.js';
import { hard } from '../bench/hard-vm.js';
import { traceOf } from '../src/step-traces.js';

const NAMED = process.env.C1_CASES?.split(' ');
const [COUNT, SEED] = [Number(process.env.C1_COUNT ?? 12), Number(process.env.C1_SEED ?? 1)];

/** How many answers were compared. 0: there is no VM in it */
async function compare(script, name, choicesOf) {
  const [records] = await traceOf(script);
  const found = bothViews(records, choicesOf);
  const [first] = found?.differs ?? [];
  assert.equal(first && `${name}, ${found.differs.length} differ: ${firstDifference(first)}`, undefined);
  for (const other of found?.bySymbol ?? []) assert.match(other, /"name":"[^"]+\[a symbol\]"/, name);
  symbols += found?.bySymbol.length ?? 0;
  return found?.same ?? 0;
}
let symbols = 0;

test('random programs', { skip }, async () => {
  let count = 0;
  for (const [, name, script] of scripts()) if (script) count += await compare(script, name);
  assert.ok(count > 0, 'no program was a VM');
});

test('handlers that change lists', { skip }, async () => {
  for (let n = SEED; n < SEED + COUNT; n++) assert.ok(await compare(handlersOf(n), `handlers ${n}`), `handlers ${n}`);
  assert.ok(symbols > 0, 'nothing was stored under a symbol');
});

const OTHERS = ['functions/closures', 'functions/direct', 'functions/captured', 'chosen/subroutine', 'chosen/function'];
for (const name of NAMED ?? OTHERS)
  test(`the VM ${name}`, { skip }, async () => {
    const { script, seen } = caseNamed(name).load();
    assert.ok(await compare(script(seen), name));
  });

test('a VM with a key and two stacks', { skip }, async () => {
  assert.ok(await compare(hard(3).source({ name: 'chrome', list: [5, 9, 1000] }), 'hard'));
});

test('what a person says that a list is', { skip }, async () => {
  const choices = (view) => [[view.roles.find((one) => one.role === 'stack').slot, 'registers']];
  assert.ok(await compare(functionVms.stack.source([3, 4]), 'chosen roles', choices));
});
