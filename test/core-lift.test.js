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

// Registers that hold BigInt values. The V8 test program of build 53 writes them into its trace; an older one does not
// say what they are.
const WITH_BIG = (more) => `((x) => {
  const C = [0, 5n, 1, 2, 1, 3, 0, 9007199254740993n, 4, 5, 1, 0, 7n, 2, 5, 0, 3n, 1, 3, 5, 0, 1n, 1, 4, 5, 6], S = [], M = [x, 0n];
  for (let p = 0; ; )
    switch (C[p++]) {
      case 0: S.push(C[p++]); break;
      case 1: S.push(M[0]); break;
      case 2: S.push(S.pop() * S.pop()); break;
      case 3: S.push(BigInt.asUintN(64, S.pop() - (S.pop() << 3n))); break;
      case 4: S.push(-S.pop() ^ ~S.pop()); break;
      case 5: M[0] = S.at(-1); M[1] += M[0] & 0xffn; ${more} break;
      case 6: return M.join() + typeof S[0] + S;
    }
})(12345678901234567890n)`;
test('calculations with BigInts', { skip }, async () => {
  for (const more of ['', 'if (M[1] > 100) M[1] -= 3n;', 'S.push(M[1] == 7 ? 1n : 2n);', 'M[M[1] % 2n] ??= M[1]++;'])
    assert.ok(await compare(WITH_BIG(more), more || 'nothing more'), more);
});
