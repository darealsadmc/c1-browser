// Everything that a lift knows of a VM stays as it is: each step with its formulas, what was there before it began,
// what is a constant, who made an object, what every place held. Most of that is never seen in the code, and a wrong
// note in it only shows much later, in a VM that nobody has tried. The answers are those that the lift in JavaScript
// gave too, without what was repaired since (core/src/repairs.rs). Of each program every field is kept by itself, so
// a change names the part that changed.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BIT_VMS, bitVm } from './bit-vms.js';
import { skip as noCore } from './built-core.js';
import { programOfCalls, programOfLateNumbers } from './calls-programs.js';
import { skip as noHook } from './hook.js';
import { madeOf, MORE, REST, RIGHT } from './made-bodies.js';
import { KINDS } from './one-instruction.js';
import { sameAsStored } from './stored.js';
import { scripts } from './vm-scripts.js';
import { handlersOf } from './walk-programs.js';
import { liftOfCore } from './lift-of-core.js';
import { CASES } from '../bench/benchmark/cases.js';
import { stepsOf } from '../src/shadow.js';
import { traceOf } from '../src/step-traces.js';

const skip = noCore || noHook;
const MOST = 150_000; // Bytes of the steps in a trace that is not named here
const LARGER = ['eval/fnv1a', 'blind/checksum', 'text/crc32'];

/** Keeps the lifts of these programs: [[name, script, how the core is asked]]. Gives how many of them had a VM. */
async function keep(name, programs, most = Infinity) {
  const [questions, answers] = [[], []];
  let found = 0;
  for (const [about, script, how] of programs) {
    const [records] = await traceOf(script);
    if (stepsOf(records).length > most) continue;
    const lifted = liftOfCore(records, how);
    found += Number(!!lifted && !lifted.fault);
    for (const [field, value] of Object.entries(lifted ?? { none: null })) {
      questions.push(`${about} .${field}: ${script}`);
      answers.push(value ?? null);
    }
  }
  sameAsStored(`lifts-${name}`, questions, answers);
  return found;
}
const numbered = (count, name, programOf, how = () => ({})) =>
  Array.from({ length: count }, (_, n) => [`${name} ${n + 1}`, programOf(n + 1), how(n + 1)]);

test('random VMs', { skip }, async () => {
  const programs = [...scripts(1, 3)].filter(([, , script]) => script).map(([, name, script]) => [name, script]);
  assert.ok((await keep('random', programs)) > programs.length / 2);
});

test('handlers that change lists with functions of the language', { skip }, async () => {
  const how = (n) => (n % 3 ? {} : { formulas: n % 7 });
  assert.equal(await keep('handlers', numbered(24, 'handlers', handlersOf, how)), 24);
});

test('functions that handlers make', { skip }, async () => {
  const programs = Object.entries(KINDS).flatMap(([kind, scriptOf]) =>
    [RIGHT, REST, MORE].flatMap(Object.entries).map(([name, bodies]) => {
      const [body, own = '', called = (vm) => `${vm}([5, 12, 7, 30], 6, 11)`] = [bodies].flat();
      return [`${kind}: ${name}`, called(scriptOf(body, own))];
    }),
  );
  assert.equal(await keep('made', programs), programs.length);
  await keep('made-random', numbered(10, 'program', madeOf));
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
const failing = (code) => `(function (x, y) { const nothing = null, s = [], h = [];
      const C = [4, 3, 1, 9, 3, 7, 2, 4, 2, 5, 6, 1, 17, 7, 2, 4, 1, 6, 8];
      let p = 0; const H = { 1() { h.push(C[p++]); }, 2() { h.pop(); }, 3() { s.push(x); }, 4() { s.push(C[p++]); },
        5() { s.push(y); }, 6() { const k = s.pop(); s.push(s.pop() + String(k)); }, 7() { s.push(${code}); } };
      while (C[p] !== 8) { try { H[C[p++]](); } catch (e) { if (!h.length) throw e; p = h.pop(); s.push(typeof e); } }
      return s.join(); })("{", 12)`;

test('handlers in which something fails', { skip }, async () => {
  const programs = Object.entries(FAILS).map(([name, code]) => [name, failing(code)]);
  assert.equal(await keep('failing', programs), programs.length);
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

test('BigInts, and texts of which the trace has only the beginning', { skip }, async () => {
  const programs = Object.entries({ BigInts: WITH_BIG(''), 'long texts': LONG });
  assert.equal(await keep('values', programs), programs.length);
});

test('VMs that are known by the calls of their handlers', { skip }, async () => {
  const isByCalls = () => ({ isByCalls: true });
  const ofBits = BIT_VMS.map((kind) => [`bits, ${kind}`, bitVm(kind)([3, 7, 1, 9, 4, 12, 5, 8, 2]), isByCalls()]);
  assert.equal(await keep('bits', ofBits), ofBits.length);
  const some = numbered(20, 'calls', (n) => programOfCalls(3159 + n), isByCalls);
  const late = numbered(8, 'late', (n) => programOfLateNumbers(3159 + n), isByCalls);
  assert.ok((await keep('calls', [...some, ...late])) > 9);
});

test('the VMs of the benchmark', { skip }, async () => {
  // Some put a random number of lines in front of their code, which has to be the same one here.
  const all = CASES.map(({ name, load }) => {
    const { script, seen } = load();
    return [name, script(seen).replaceAll('Math.random()', '0.5')];
  });
  const isLarger = ([name]) => LARGER.includes(name);
  assert.ok(
    (await keep(
      'benchmark',
      all.filter((one) => !isLarger(one)),
      MOST,
    )) > 20,
  );
  await keep('benchmark-larger', all.filter(isLarger));
});
