// The core goes the whole way alone: from the trace of a script to the code of the program of its VM, the same letter
// for letter as JavaScript prints it. `C1_SEED` and `C1_COUNT` choose other random programs, `C1_CASES` other VMs of
// the benchmark, by name.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import './lift-without.js';

// Only now, since the parts that the core does not have have to be gone before src/lift.js is read
const { skip } = await import('./core.js');
const { asked, differences } = await import('./whole-lifts.js');
const { scripts } = await import('./random-lifts.js');
const { codeOf, functionsIn } = await import('./told-code.js');
const { liftOf } = await import('./told-lifts.js');
const { decompile } = await import('../src/decompile.js');
const { explain } = await import('../src/explain.js');
const { findDispatch, lift } = await import('../src/lift.js');
const { traceOf } = await import('../src/step-traces.js');
const { stepsOf } = await import('../src/shadow.js');
const { CASES } = await import('../bench/benchmark/cases.js');

const MOST = 150_000; // Bytes of the steps in a trace that is not named here
const LARGER = ['eval/fnv1a', 'blind/checksum', 'text/crc32'];
const NAMED = process.env.C1_CASES?.split(' ');
const seen = { programs: 0, lines: 0, JavaScript: 0, Rust: 0 };

/** Whether there is a VM in it */
async function compare(script, name, most = Infinity) {
  const [records] = await traceOf(script);
  if (stepsOf(records).length > most) return false;
  let from = performance.now();
  const dispatch = findDispatch(records);
  const lifted = dispatch && lift(records, { dispatch });
  const mine = lifted && codeOf(decompile(lifted, explain(lifted)));
  seen.JavaScript += performance.now() - from;
  const functions = lifted ? functionsIn(liftOf(lifted, {}, { hasBig: true }), lifted) : [];
  from = performance.now();
  const other = asked('code', records, { functions });
  seen.Rust += performance.now() - from;
  const [first] = differences(JSON.parse(JSON.stringify(mine)), other);
  assert.equal(first && `${name} ${first[0]}: ${JSON.stringify(first.slice(1)).slice(0, 600)}`, undefined);
  seen.programs += Number(!!mine);
  seen.lines += mine?.lines.length ?? 0;
  return !!mine;
}
const told = () => `${JSON.stringify(seen, (_, v) => (typeof v === 'number' ? Math.round(v) : v))}, times in ms`;

test('random programs', { skip }, async (t) => {
  for (const [, name, script] of scripts()) if (script) await compare(script, name);
  t.diagnostic(told());
  assert.ok(seen.programs > 0, 'no program was a VM');
});

test('the VMs of the benchmark', { skip }, async (t) => {
  let found = 0;
  for (const { name, load } of CASES) {
    if (NAMED && !NAMED.includes(name)) continue;
    const { script, seen: input } = load();
    if (await compare(script(input), name, NAMED || LARGER.includes(name) ? Infinity : MOST)) found++;
  }
  t.diagnostic(told());
  assert.ok(found > 0, 'no script had a VM');
});
