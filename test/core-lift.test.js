// The lift in Rust gives the same as src/lift.js: from the trace of a script to what each instruction of its VM did.
// `C1_SEED` and `C1_COUNT` choose other random programs, `C1_CASES` other VMs of the benchmark, by name.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { skip } from './built-core.js';
import { madeOf, MORE, REST, RIGHT } from './made-bodies.js';
import { KINDS } from './one-instruction.js';
import { scripts } from './random-lifts.js';
import { handlersOf } from './walk-programs.js';
import { liftOfCore } from './lift-of-core.js';
import { both, differences } from './whole-lifts.js';
import { skip as noBigInts } from './with-big-ints.js';
import { CASES } from '../bench/benchmark/cases.js';
import { lift } from '../src/lift.js';
import { stepsOf } from '../src/shadow.js';
import { traceOf } from '../src/step-traces.js';

const MOST = 150_000; // Bytes of the steps in a trace that is not named here
const LARGER = ['eval/fnv1a', 'blind/checksum', 'text/crc32'];
const NAMED = process.env.C1_CASES?.split(' ');
const [COUNT, SEED] = [Number(process.env.C1_COUNT ?? 10), Number(process.env.C1_SEED ?? 1)];

/** What was lifted, or nothing if there is no VM in it */
async function compare(script, name, { most = Infinity, ...how } = {}) {
  const [records] = await traceOf(script);
  if (stepsOf(records).length > most) return false;
  const { mine, other } = both(records, how);
  const [first] = differences(mine, other);
  assert.equal(first && `${name} ${first[0]}: ${JSON.stringify(first.slice(1)).slice(0, 600)}`, undefined);
  return mine;
}

test('random programs', { skip }, async () => {
  let found = 0;
  for (const [, name, script] of scripts()) if (script && (await compare(script, name))) found++;
  assert.ok(found > 0, 'no program was a VM');
});

test('handlers that change lists with functions of the language', { skip }, async () => {
  const [seed, count] = [Number(process.env.C1_SEED ?? 1), Number(process.env.C1_COUNT ?? 24)];
  let changed = 0;
  for (let n = seed; n < seed + count; n++) {
    const lifted = await compare(handlersOf(n), `handlers ${n}`, n % 3 ? {} : { formulas: n % 7 });
    assert.ok(lifted, `handlers ${n} are no VM`);
    const { places } = lifted.held;
    changed += places.filter(([, , , , , , , writes]) => writes.some(([, , how]) => how === 'built-in')).length;
  }
  assert.ok(changed > count, `${changed} places`);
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

// The first place compares the next number with the one that ends the loop, so every handler is a function beside the
// VM. What failed in one belongs to it, and not to the instruction that called it.
const FAILS = {
  'a built-in': 'JSON.parse(x)',
  'a read by name': 'nothing.some',
  'a read by key': 'nothing[x]',
  'a name that is not there': 'missing',
  'a constructor': 'new RegExp(x + "(")',
  'an iterator': '[...4]',
  'a calculation': '5n + x',
  'a question for a key': '"a" in x',
  'a question for a class': 'x instanceof 5',
  'a function of its own': '(() => { throw x; })()',
};
for (const [name, code] of Object.entries(FAILS))
  test(`a handler in which something fails: ${name}`, { skip }, async () => {
    const script = `(function (x, y) { const nothing = null, s = [], h = [];
      const C = [4, 3, 1, 9, 3, 7, 2, 4, 2, 5, 6, 1, 17, 7, 2, 4, 1, 6, 8];
      let p = 0; const H = { 1() { h.push(C[p++]); }, 2() { h.pop(); }, 3() { s.push(x); }, 4() { s.push(C[p++]); },
        5() { s.push(y); }, 6() { const k = s.pop(); s.push(s.pop() + String(k)); }, 7() { s.push(${code}); } };
      while (C[p] !== 8) { try { H[C[p++]](); } catch (e) { if (!h.length) throw e; p = h.pop(); s.push(typeof e); } }
      return s.join(); })("{", 12)`;
    assert.ok(await compare(script, name), 'no VM');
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
    if (await compare(script(seen), name, { most: NAMED || LARGER.includes(name) ? Infinity : MOST })) found++;
  }
  assert.ok(found > 0, 'no script had a VM');
});

// Registers that hold BigInt values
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
// A trace has the first 1,024 characters of a text, its length and its number.
const LONG = `var T=['short','ab'.repeat(900),'ab'.repeat(900)+'c','ab'.repeat(1100)],o={last:''};
function vm(C,q){var r=[0,0,0,0],p=0,a,b;for(;;)switch(C[p++]){case 1:a=C[p++];r[a]=q[C[p++]];break;
case 2:a=C[p++];b=C[p++];r[a]=r[a]===r[b];break;case 3:a=C[p++];r[a]=r[C[p++]].length;break;
case 4:o.last=r[C[p++]];break;case 5:a=C[p++];b=C[p++];if(!r[a])p=b;break;
case 6:a=C[p++];r[a]=r[a]+r[C[p++]];break;case 7:return r[C[p++]]}}
vm([1,0,1,1,1,2,3,2,0,4,0,2,0,1,5,0,17,1,3,0,1,0,3,1,1,3,2,0,1,3,0,1,6,2,0,4,1,7,2],T)`;
test('texts of which the trace has only the beginning', { skip }, async () => {
  const lifted = await compare(LONG, 'long texts');
  assert.ok(lifted.cuts.length >= 2, `${lifted.cuts.length} texts were cut`);
});

// In a register, in a variable of the function around it, in an object and in a list
const COUNTERS = {
  register: ['let p = 0;', 'p'],
  'variable around it': ['let p = 0; const now = () => p;', 'p'],
  object: ['const o = { p: 0, n: 0 };', 'o.p'],
  list: ['const o = [0, 0];', 'o[1]'],
};
const counting = ([begin, p]) => `((C, r) => {
  ${begin}
  for (;;)
    switch (C[${p}++]) {
      case 1: r[C[${p}++]] = C[${p}++]; break;
      case 2: r[C[${p}++]] += r[C[${p}++]]; break;
      case 3: if (r[C[${p}++]] < 20) ${p} = C[${p}]; else ${p}++; break;
      case 4: return r[0];
    }
})([1, 0, 1, 1, 1, 2, 2, 0, 1, 2, 1, 0, 3, 0, 6, 4], [5, 6])`;
test('a place that a person calls the position', { skip }, async () => {
  const seen = new Set();
  for (const [name, how] of Object.entries(COUNTERS)) {
    const [records] = await traceOf(counting(how));
    const { steps, runs } = lift(records);
    const written = steps.flatMap(({ stretches }) => stretches.flatMap(({ effects }) => effects.map((e) => e.place)));
    const places = new Set([runs[0].pc, ...written.filter((place) => !/^\d/.test(place))]);
    for (const position of [...places].slice(0, 6)) {
      const { mine, other } = both(records, { position });
      assert.deepEqual(differences(mine, other, 1), [], `${name}, ${position}`);
      if (mine) seen.add(JSON.stringify(mine.steps).length);
    }
  }
  assert.ok(seen.size > 4, `${seen.size} kinds of lifts`);
});

test('calculations with BigInts', { skip: skip || noBigInts }, async () => {
  for (const more of ['', 'if (M[1] > 100) M[1] -= 3n;', 'S.push(M[1] == 7 ? 1n : 2n);', 'M[M[1] % 2n] ??= M[1]++;'])
    assert.match(JSON.stringify(await compare(WITH_BIG(more), more || 'nothing more')), /"b":"\d{17}/, more);
});

// 7.5 MB, and its first walk keeps more formulas than the second one before that throws some away for the first time.
// JavaScript needs 90 seconds for it, so what it gave stands here.
const SUMS = new URL('../bench/others/javascript-obfuscator/sums.js', import.meta.url);
test('a long trace whose walks keep different numbers of formulas', { skip }, async () => {
  const [records] = await traceOf(`${readFileSync(SUMS, 'utf8')}\n;f(7)`);
  const { steps, runs } = liftOfCore(records);
  const kinds = new Set(steps.map(({ kind }) => kind));
  assert.deepEqual([steps.length, kinds.size, runs.length], [10, 4, 5]);
});

// #400: src/lift-by-ways.js breaks off, since the first part of it has no run of the VM. Rust reads all of it.
test('a trace whose first runs come late', { skip }, async () => {
  const [records] = await traceOf(readFileSync(SUMS, 'utf8'));
  const { steps, runs } = liftOfCore(records);
  assert.deepEqual([steps.length, runs.length], [11, 11]);
});
