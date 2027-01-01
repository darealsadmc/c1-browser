// The scripts with a VM on which the whole analysis is tried: random ones, those of the benchmark whose programs have
// functions, and written ones, each with something that the analysis once got wrong or that needs a way of its own.
import { caseNamed } from '../bench/benchmark/cases.js';
import { statementsOf } from '../bench/mixed/index.js';
import { FORMS } from './caught-forms.js';
import { answer, KINDS } from './one-instruction.js';

const INPUTS = [[5, 12, 7, 30], 6, 11];

// VMs whose programs have functions, or call the interpreter again: the random ones have neither
const OTHERS = [
  ...['stack', 'registers', 'closures', 'direct', 'captured'].map((name) => `functions/${name}`),
  ...['subroutine', 'subroutine-twice', 'function', 'jump'].map((name) => `chosen/${name}`),
];
// What an instruction catches, makes and leaves unused, see core/src/instructions/mod.rs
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

/** [number, name, text], `count` random ones from `seed` on and then the written ones */
export function* scripts(seed, count) {
  let number = seed + count;
  for (let n = seed; n < number; n++) yield [n, `${n}`, randomScript(n)];
  for (const name of OTHERS) {
    const { script, seen } = caseNamed(name).load();
    yield [number++, name, script(seen)];
  }
  for (const [name, script] of Object.entries(VMS)) yield [number++, name, script];
  for (const [n, body] of BODIES.entries())
    for (const kind of [0, 1]) yield [number++, `body ${n}/${kind}`, called(inKind(kind, body))];
}
