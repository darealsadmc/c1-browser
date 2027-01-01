// The core goes the whole way alone: from the trace of a script to the code of the program of its VM, the same letter
// for letter as JavaScript prints it. `C1_SEED` and `C1_COUNT` choose other random programs, `C1_CASES` other VMs of
// the benchmark, by name.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CASES } from '../bench/benchmark/cases.js';
import { decompile } from '../src/decompile.js';
import { explain } from '../src/explain.js';
import { findDispatch, lift } from '../src/lift.js';
import { stepsOf } from '../src/shadow.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './built-core.js';
import { scripts } from './random-lifts.js';
import { codeOf, sourcesOf } from './told-code.js';
import { handlersOf } from './walk-programs.js';
import { asked } from './lift-of-core.js';
import { differences } from './whole-lifts.js';

const MOST = 150_000; // Bytes of the steps in a trace that is not named here
const LARGER = ['eval/fnv1a', 'blind/checksum', 'text/crc32'];
const NAMED = process.env.C1_CASES?.split(' ');
const [COUNT, SEED] = [Number(process.env.C1_COUNT ?? 40), Number(process.env.C1_SEED ?? 1)];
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
  from = performance.now();
  const other = JSON.parse(asked('code', records, { sources: sourcesOf(records) }));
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

test('handlers that change lists', { skip }, async (t) => {
  for (let n = SEED; n < SEED + COUNT; n++) assert.ok(await compare(handlersOf(n), `handlers ${n}`), `handlers ${n}`);
  t.diagnostic(told());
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
