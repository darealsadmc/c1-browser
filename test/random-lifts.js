// Compares a part of the core with its JavaScript on the lifts of random VMs, and on what random changes make of them.
// C1_COUNT=<n> takes so many VMs, C1_CHANGES=<n> changes each so often, C1_SEED=<n> takes others, C1_SHOW=<n> prints so
// many that differ, C1_ONLY=<name> takes only the VM of that name, C1_PART=<n>/<m> each m-th VM from the n-th on,
// counted from 0.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { answer, KINDS } from './one-instruction.js';
import { caseNamed } from '../bench/benchmark/cases.js';
import { statementsOf } from '../bench/mixed/index.js';
import { chooseVm } from '../src/candidates.js';
import { lift } from '../src/lift.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { FORMS } from './caught-forms.js';
import { programOf as built } from './core.js';
import { changed } from './lift-changes.js';
import { Untold } from './told-lifts.js';

const COUNT = Number(process.env.C1_COUNT ?? 40);
const CHANGES = Number(process.env.C1_CHANGES ?? 25);
const SEED = Number(process.env.C1_SEED ?? 1);
const ONLY = process.env.C1_ONLY;
const [PART, PARTS] = (process.env.C1_PART ?? '0/1').split('/').map(Number);
/** Whether the `n`th VM belongs to what was asked for */
export const isAsked = (n, name) => (ONLY ? name === ONLY : n % PARTS === PART);
const INPUTS = [[5, 12, 7, 30], 6, 11];

// VMs whose programs have functions, or call the interpreter again: the random ones have neither
const OTHERS = [
  ...['stack', 'registers', 'closures', 'direct', 'captured'].map((name) => `functions/${name}`),
  ...['subroutine', 'subroutine-twice', 'function', 'jump'].map((name) => `chosen/${name}`),
];
// What an instruction catches, makes and leaves unused, see src/instructions.js
const BODIES = [
  'let n = 0; try { n = JSON.parse(y > 8 ? "{" : "5"); } catch { n = y; } r[t] = n;',
  'try { x[9].z = y; } catch { x[1] = y; } r[t] = x[1] + 1;',
  'const o = { a: y }; const f = (n) => n + o.a; r[t] = [y, 1].map(f)[0];',
  'const n = x.splice(x.length - 1, 1); r[t] = n[0] + y;',
  'const n = y % 3; const o = { n }; const f = () => o; x.splice(x.length - n, n); const g = () => f; r[t] = x.length;',
  'const q = [x[1], y]; x.push(q[0]); const n = x.splice(x.length - 1, 1); r[t] = n[0] + q[1];',
  ...Object.values(FORMS),
];

// A stack VM: 1 a constant, 2 an argument, 3 adds, 4 writes into its own program, 5 jumps back while an entry is above
// zero, 6 makes a function of the program, 7 calls one, 8 leaves the result in its memory, 9 gives it back. `more` are
// other handlers.
export const stackVm = (
  code,
  { by = 'f.apply(null, [v])', calls = 'run(0, [6, 11])', keeps = '', more = '' } = {},
) => `(() => {
  const C = [${code}], M = [0, 0];
  function run(p, a) {
    const S = [];
    for (;;)
      switch (C[p++]) {
        case 1: S.push(C[p++]); break;
        case 2: S.push(a[C[p++]]); break;
        case 3: S.push(S.pop() + S.pop()); break;
        case 4: { const to = C[p++]; C[to] = C[p++]; break; }
        case 5: { const to = C[p++]; if (a[0]-- > 0) p = to; break; }
        case 6: { const at = C[p++]; S.push(function (v) { return run(at, [v, this === M ? 1 : 2]); }); break; }
        case 7: { const v = S.pop(), f = S.pop(); S.push(${by}); break; }
        case 8: M[C[p++]] = S.pop(); break;
        case 9: { ${keeps} return S.pop(); }
        case 10: return;
        ${more}
      }
  }
  return ${calls};
})()`;
const CALLING = [6, 9, 2, 0, 7, 2, 1, 3, 9, 2, 0, 1, 5, 3, 9];
// Registers that are closures: each has a scope of its own, and all of them have the same code. `more` is what adding
// does besides, and `last` what the program gives back.
const closureVm = (more = '', last = 'R[C[p++]].get()') => `(() => {
  const register = (v) => ({ get: () => v, set: (w) => (v = w) });
  const C = [1, 0, 6, 1, 1, 7, 2, 2, 0, 1, 2, 0, 2, 2, 3, 1, 0, 2, 0, 1, 2, 4, 0], R = [0, 0, 0, 0].map(register), L = [];
  let last = 0;
  for (let p = 0; ; )
    switch (C[p++]) {
      case 1: { const to = C[p++]; R[to].set(C[p++]); break; }
      case 2: { const [to, a, b] = [C[p++], C[p++], C[p++]]; R[to].set(R[a].get() + R[b].get()); ${more} break; }
      case 3: { const a = C[p++], b = C[p++]; R[a].set(R[b].get() * 2); break; }
      case 4: return ${last};
    }
})()`;
const VMS = {
  'registers that are closures': closureVm(),
  'one of them goes into a list': closureVm('L.push(R[to]);'),
  'one of them goes into a list with its function': closureVm('L.push(R[to].get);'),
  'one of them is asked about': closureVm('if (R[1].get() > 8) L.push(1);'),
  'one of them is given to a function': closureVm('L.push(parseInt(R[1].get(), 12));'),
  'a built-in function writes into one': closureVm('[p].forEach(R[1].set);'),
  'one of them is replaced': closureVm('R[1] = register(p);'),
  'one of them decides about a place': closureVm('L[R[1].get()] = R[0]; L[p] = L[R[1].get()];'),
  'one of them is given back': closureVm('', 'R[1]'),
  'one whose number changes goes into a list': closureVm('last = (last + 1) % 3; L.push(R[last].get);'),
  'a program that changes itself': stackVm([1, 0, 2, 0, 3, 4, 9, 7, 1, 1, 3, 4, 1, 5, 5, 0, 9]),
  'one that decides about its own changes': stackVm([4, 4, 1, 1, 9, 3, 4, 4, 2, 2, 1, 5, 3, 2, 0, 9]),
  'two runs': stackVm([2, 0, 2, 1, 3, 9], { calls: 'run(0, [6, 11]) + run(0, [7, 2])' }),
  'two runs with functions': stackVm(CALLING, { calls: 'run(0, [6, 11]) + "," + run(0, [7, 2])' }),
  'a call through apply()': stackVm(CALLING),
  'a call through call()': stackVm(CALLING, { by: 'f.call(M, v)' }),
  'a call through Reflect.apply()': stackVm(CALLING, { by: 'Reflect.apply(f, M, [v])' }),
  'a call on an object': stackVm(CALLING, { by: '(M.f = f, M.f(v))' }),
  'a result in the memory': stackVm([2, 0, 2, 1, 3, 1, 0, 3, 1, 0, 3, 8, 0, 10], { calls: '(run(0, [6, 11]), M[0])' }),
  'two results in the memory': stackVm([2, 0, 1, 4, 3, 1, 0, 3, 8, 1, 2, 1, 8, 0, 10], {
    calls: '(run(0, [6, 11]), M[0] + "|" + M[1])',
  }),
  // Its program gives the instructions 7 and 8 their handlers, one as a function and one as a text.
  'handlers that are made on the way': `(() => {
    const H = [], C = [1, 0, 5, 7, 7, 6, 8, 8, 1, 7, 8, 7], S = [];
    H[1] = () => S.push(6 + C[p++]);
    H[5] = () => { H[C[p++]] = (n) => S.push(S.pop() * 2 + n); };
    H[6] = () => { H[C[p++]] = new Function('n', 'this.push(this.pop() - n)').bind(S); };
    let p = 0;
    while (p < C.length) H[C[p++]](2);
    return S.pop();
  })()`,
  'a function that nobody uses': stackVm([2, 0, 2, 1, 3, 1, 0, 3, 1, 0, 3, 9], {
    keeps: 'const o = { a }, g = () => o; M[1] = p;',
  }),
};

// Texts of which the trace has only the beginning
VMS['long texts'] = stackVm(
  [11, 0, 11, 1, 12, 2, 0, 11, 0, 12, 3, 2, 0, 13, 3, 11, 1, 13, 3, 8, 1, 2, 0, 8, 0, 11, 0, 9],
  {
    calls: "run(0, ['cd'.repeat(700), 3])",
    more: `case 11: S.push(T[C[p++]]); break; case 12: S.push(S.pop() === S.pop() ? 1 : 2); break;
    case 13: { const t = S.pop(); S.push(typeof t === 'string' ? t.charCodeAt(a[1]) + t.length : 0); break; }`,
  },
).replace('const C', "const T = ['ab'.repeat(600), 'ac'.repeat(600)], C");
const CALLED = [6, 9, 2, 0, 7, 2, 1, 3, 9, 2, 0, 1, 5, 3, 9];
// More ways to begin a function of the program: with lists of its own, on its memory, with one that all share.
export const OTHER_FUNCTIONS = Object.entries({
  'a list of arguments': { by: 'run.apply(null, [9, [v, 1]])' },
  'a memory that is new': { by: 'f.call({ up: M, args: [v] }, v)' },
  'one memory for all': { by: '(M[0] = v, M[1] = 0, f.call(M, v))' },
  'the stack itself': { by: 'f.apply(S, S.splice(0, 1).concat(v))' },
}).flatMap(([name, how]) => [1, 2].map((n) => [`${name} ${n}`, stackVm(CALLED, { ...how, calls: n > 1 ? 'run(0, [6, 11]) + "," + run(0, [7, 2])' : 'run(0, [6, 11])' })])); // prettier-ignore
// Functions that find what they work on in the memory of the interpreter: whether each call begins it anew, whether a
// function inside another one uses it as well, and one that gets the same argument twice. 11 reads the memory, 12 makes
// a function whose list is its arguments.
const READS = 'case 11: S.push(M[C[p++]]); break; case 12: { const at = C[p++]; S.push(function () { return run(at, arguments); }); break; }'; // prettier-ignore
const TWICE = [6, 12, 2, 0, 7, 6, 12, 2, 1, 7, 3, 9];
const READING = {
  'reads and writes': [...TWICE, 11, 0, 11, 1, 3, 8, 1, 11, 1, 9],
  'only reads': [...TWICE, 11, 0, 11, 1, 3, 9],
  'calls one that writes': [...TWICE, 11, 0, 6, 22, 11, 1, 7, 3, 11, 1, 9, 11, 0, 1, 2, 3, 8, 1, 11, 1, 9],
  'calls one that reads': [...TWICE, 11, 0, 6, 22, 11, 1, 7, 3, 11, 0, 9, 11, 0, 1, 2, 3, 9],
  'has two arguments': [12, 12, 2, 0, 7, 12, 12, 2, 1, 7, 3, 9, 2, 0, 2, 1, 3, 9],
};
const SET_UP = {
  'all anew': '(M[0] = v, M[1] = 0, f.call(M, v, v))',
  'one entry anew': '(M[0] = v, f.call(M, v, v))',
  'nothing anew': 'f.call(M, v, v)',
  'another object each time': 'f.call({ 0: v, 1: 0 }, v, v)',
};
for (const [body, code] of Object.entries(READING))
  for (const [how, by] of Object.entries(SET_UP))
    OTHER_FUNCTIONS.push([`${body}, ${how}`, stackVm(code, { by, more: READS })]);

const inKind = (n, body) => KINDS[Object.keys(KINDS)[n % 2]](body, '');
function randomScript(seed) {
  const { lines, end } = statementsOf(seed);
  const source = inKind(seed, [...lines, end].join(' '));
  try {
    answer(source, INPUTS);
  } catch {
    return null; // Such as a name that is used before it is made
  }
  return called(source);
}
const called = (source) => `${source}(${INPUTS.map((v) => JSON.stringify(v))})`;

/** The scripts whose lifts are compared: [number, name, text] */
export function* scripts() {
  let number = SEED + COUNT;
  for (let seed = SEED; seed < number; seed++) yield [seed, `${seed}`, randomScript(seed)];
  for (const name of OTHERS) {
    const { script, seen } = caseNamed(name).load();
    yield [number++, name, script(seen)];
  }
  for (const [name, script] of Object.entries(VMS)) yield [number++, name, script];
  for (const [n, body] of BODIES.entries())
    for (const kind of [0, 1]) yield [number++, `body ${n}/${kind}`, called(inKind(kind, body))];
}

/** `withCopy`: the lift has a copy of the whole program, for which the script runs a second time. */
export async function liftedFrom(script, withCopy = false) {
  const [records] = await traceOf(script);
  const { chosen, others } = await chooseVm(records, resultOf);
  const { dispatch } = chosen ?? others[0] ?? {};
  if (withCopy && dispatch?.fetch) return lift((await traceOf(script, dispatch.fetch))[0]);
  if (chosen) return chosen.lifted;
  // Too short to be told from a script that is no VM
  return dispatch ? lift(records, dispatch) : null;
}

/** `below(n)`: a random number below n */
export function randomFrom(seed) {
  let state = seed;
  return (n) => {
    state = (state + 0x6d2b79f5) | 0;
    let x = Math.imul(state ^ (state >>> 15), state | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) % n;
  };
}
/** The lift of a VM, and what random changes make of it: [name, lift] */
export function* liftsOf(seed, vm, lifted) {
  yield [vm, lifted];
  for (let n = 1; n <= CHANGES; n++) {
    yield [`${vm}/${n}`, { ...lifted, ...changed(lifted, randomFrom(seed * 1000 + n)) }];
  }
}

const MOST_LETTERS = 1e8; // Of one question. Larger texts do not fit into a string of V8
/** What c1-compare makes of each of these lines */
export function saysOf(mode, lines) {
  const folder = mkdtempSync(path.join(tmpdir(), `c1-${mode}-`));
  const file = path.join(folder, 'lifts');
  const all = [];
  try {
    for (let from = 0, to = 0; from < lines.length; from = to) {
      let letters = 0;
      do letters += lines[to++].length;
      while (to < lines.length && letters + lines[to].length < MOST_LETTERS);
      writeFileSync(file, lines.slice(from, to).join('\n'));
      const out = execFileSync(built('c1-compare'), [mode, file], { encoding: 'utf8', maxBuffer: 1 << 29 });
      for (const line of out.split('\n')) if (line) all.push(JSON.parse(line));
    }
    return all;
  } finally {
    rmSync(folder, { recursive: true });
  }
}
/**
 * `mode`: that of c1-compare. `lineOf`: the lift as a line for it. `foundIn`: what the JavaScript makes of the lift, as
 * c1-compare writes it. `more`: other scripts, [name, text][]. Each has to have a lift, except those in `without`.
 * `known`: lifts that differ for a reason that is written there. `withCopy`: see liftedFrom().
 */
export async function compareLifts(t, mode, lineOf, foundIn, { more = [], without = [], known = [], withCopy } = {}) {
  const [lines, says] = [[], []];
  let [mine, vms, failed, untold] = [0, 0, 0, 0];
  const others = more.map(([name, script], n) => [SEED + 100_000 + n, name, script]);
  for (const [n, [seed, vm, script]] of [...scripts(), ...others].entries()) {
    if (!isAsked(n, vm)) continue;
    const first = script && (await liftedFrom(script, withCopy));
    // A random one can be too short for a VM. One that was written for this comparison has to be in it.
    if (!first) {
      assert.ok(without.includes(vm) || !others.some(([n]) => n === seed), `${vm} is not lifted`);
      continue;
    }
    vms++;
    for (const [name, lifted] of liftsOf(seed, vm, first)) {
      let line;
      try {
        line = lineOf(lifted);
      } catch (e) {
        if (!(e instanceof Untold)) throw e;
        untold++;
        continue;
      }
      const began = performance.now();
      let found;
      try {
        found = JSON.stringify(foundIn(lifted));
      } catch (e) {
        if (name === vm) throw e;
        failed++; // No walk gives such a lift
        continue;
      }
      mine += performance.now() - began;
      lines.push(line);
      says.push([name, found]);
    }
  }
  const began = performance.now();
  const given = saysOf(mode, lines);
  const rust = performance.now() - began;
  t.diagnostic(
    `${vms} VMs, ${says.length} lifts, ${failed} impossible, ${untold} not told, JavaScript ${Math.round(mine)} ms, Rust with reading ${Math.round(rust)} ms`,
  );
  const differ = says
    .map(([name, line], n) => [name, line, JSON.stringify(given[n])])
    .filter(([name, line, other]) => line !== other && !known.includes(name));
  for (const [name, line, other] of differ.slice(0, Number(process.env.C1_SHOW ?? 0))) {
    const at = [...line].findIndex((c, n) => c !== other[n]);
    t.diagnostic(`${name} JS ${line.slice(Math.max(0, at - 60), at + 900)}`);
    t.diagnostic(`${name} RS ${other.slice(Math.max(0, at - 60), at + 900)}`);
  }
  assert.ok(ONLY || vms > COUNT / PARTS / 2);
  assert.deepEqual(
    differ.map(([name]) => name),
    [],
  );
}
