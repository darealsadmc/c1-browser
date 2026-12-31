// The lift in Rust gives the same as src/lift.js: from the trace of a script to what each instruction of its VM did.
// `C1_SEED` and `C1_COUNT` choose other random programs, `C1_CASES` other VMs of the benchmark, by name.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import './lift-without.js';

// Only now, since the parts that the core does not have have to be gone before src/lift.js is read
const { skip } = await import('./core.js');
const { both, differences } = await import('./whole-lifts.js');
const { scripts } = await import('./random-lifts.js');
const { traceOf } = await import('../src/step-traces.js');
const { stepsOf } = await import('../src/shadow.js');
const { CASES } = await import('../bench/benchmark/cases.js');

const MOST = 150_000; // Bytes of the steps in a trace that is not named here
const LARGER = ['eval/fnv1a', 'blind/checksum', 'text/crc32'];
const NAMED = process.env.C1_CASES?.split(' ');

/** Whether there is a VM in it */
async function compare(script, name, most = Infinity) {
  const [records] = await traceOf(script);
  if (stepsOf(records).length > most) return false;
  const { mine, other } = both(records);
  const [first] = differences(mine, other);
  assert.equal(first && `${name} ${first[0]}: ${JSON.stringify(first.slice(1)).slice(0, 600)}`, undefined);
  return !!mine;
}

test('random programs', { skip }, async () => {
  let found = 0;
  for (const [, name, script] of scripts()) if (script && (await compare(script, name))) found++;
  assert.ok(found > 0, 'no program was a VM');
});

test('the VMs of the benchmark', { skip }, async () => {
  let found = 0;
  for (const { name, load } of CASES) {
    if (NAMED && !NAMED.includes(name)) continue;
    const { script, seen } = load();
    if (await compare(script(seen), name, NAMED || LARGER.includes(name) ? Infinity : MOST)) found++;
  }
  assert.ok(found > 0, 'no script had a VM');
});
