// The lift in Rust gives the same as src/lift.js: from the trace of a script to what each instruction of its VM did.
// `C1_SEED` and `C1_COUNT` choose other random programs, `C1_CASES` other VMs of the benchmark, by name.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { skip } from './core.js';
import { madeOf, MORE, REST, RIGHT } from './made-bodies.js';
import { KINDS } from './one-instruction.js';
import { scripts } from './random-lifts.js';
import { both, differences } from './whole-lifts.js';
import { CASES } from '../bench/benchmark/cases.js';
import { stepsOf } from '../src/shadow.js';
import { traceOf } from '../src/step-traces.js';

const MOST = 150_000; // Bytes of the steps in a trace that is not named here
const LARGER = ['eval/fnv1a', 'blind/checksum', 'text/crc32'];
const NAMED = process.env.C1_CASES?.split(' ');
const [COUNT, SEED] = [Number(process.env.C1_COUNT ?? 10), Number(process.env.C1_SEED ?? 1)];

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

test('functions that handlers make', { skip }, async () => {
  for (const [kind, scriptOf] of Object.entries(KINDS)) {
    const all = [RIGHT, REST, MORE].flatMap(Object.entries);
    for (const [name, bodies] of all) {
      const [body, own = '', called = (vm) => `${vm}([5, 12, 7, 30], 6, 11)`] = [bodies].flat();
      assert.ok(await compare(called(scriptOf(body, own)), `${kind}: ${name}`), 'no VM');
    }
  }
});

for (let n = 0; n < COUNT; n++)
  test(`random handlers that make functions, ${SEED + n}`, { skip }, async () => {
    await compare(madeOf(SEED + n), `program ${SEED + n}`);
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
