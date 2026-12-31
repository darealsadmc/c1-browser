// Registers that are closures: each keeps its value in a scope of its own, and one function made them all. Which scope
// an instruction means is decided by the closure that the program picks, so it is a place in memory like a field.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { peeled } from '../src/peel.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

// 1: set, 2: multiply, 3: add, 4: subtract, 5: go to an address unless it is 0, 6: xor and end, 7: the case
const script = ({
  make,
  get = (r) => `${r}.get()`,
  set = (r, v) => `${r}.set(${v})`,
  own = '',
  code = LOOP,
  kind,
  isIndex,
}) => {
  const one = isIndex ? 'c[p++]' : 'R[c[p++]]'; // What x and y are
  const two = (body) => `const x = ${one}, y = ${one}; ${body}`;
  const does = (sum) => two(`${set('x', sum)};`);
  const bodies = ['', does(get('y')), does(`Math.imul(${get('x')}, ${get('y')})`),
    does(`${get('x')} + ${get('y')} | 0`), does(`${get('x')} - ${get('y')}`),
    `const x = ${one}, to = c[p++]; if (${get('x')}) p = to;`, two(`out = ${get('x')} ^ ${get('y')};`), own]; // prettier-ignore
  return `(function (a) {
  const c = [${code}]; let p = 0, out;
  const START = [0, a, 4, 31, 1, 77, 0, 0];
  ${make}
  ${KINDS[kind ?? 'functions'](bodies)}
  return out;
})`;
};
// How a handler is picked
const KINDS = {
  functions: (all) =>
    `const H = [${all.map((body) => `function () { ${body} }`)}]; while (out === undefined) H[c[p++]]();`,
  switch: (all) =>
    `while (out === undefined) switch (c[p++]) { ${all.map((b, n) => `case ${n}: { ${b} break; }`).join(' ')} }`,
  questions: (all) =>
    `while (out === undefined) { const op = c[p++]; ${all.map((b, n) => `if (op === ${n}) { ${b} }`).join(' else ')} }`,
};
// Each kind of instruction gets several registers, so a formula that means one of them is right for a part of its steps
const LOOP = [1, 6, 5, 2, 1, 3, 3, 1, 2, 2, 6, 1, 3, 6, 3, 4, 2, 4, 4, 1, 5, 5, 2, 3, 6, 1, 6];
const LONGER = [7, ...LOOP.slice(0, -3), 7, 3, 1, 7, 3, 1, 2, 6, 1, 6];
const REG = 'const reg = (v) => ({ get: () => v, set: (w) => { v = w; } });';
const ALL = 'const R = START.map((v) => reg(v));';
const ONE = { get: (r) => `${r}()`, set: (r, v) => `${r}(${v})` };
const REST = 'const reg = (v) => (...w) => (w.length ? (v = w[0]) : v);';
const FORMS = {
  // `(...w)` makes a list each time, and that is nothing that the program does
  ...Object.fromEntries(
    Object.keys(KINDS).map((kind) => [
      `one closure that takes all it is given, picked by ${kind}`,
      { make: `${REST} ${ALL}`, ...ONE, kind },
    ]),
  ),
  'a closure with a loop': {
    make: `const reg = (v) => (...w) => { let s = 0; for (let i = 0; i < 3; i++) s += i; return w.length ? (v = w[0]) : v + s - 3; };
      ${ALL}`,
    ...ONE,
  },
  'a closure that keeps the list it was given': {
    make: `const reg = (v) => { let l = [v]; return (...w) => { if (w.length) l = w; return l[0]; }; }; ${ALL}`,
    ...ONE,
    isOpen: true,
  },
  'a closure for each number that is written': {
    make: `${REST} ${ALL}`,
    isMoving: true,
    isIndex: true,
    get: (r) => `R[${r}]()`,
    set: (r, v) => `R[${r}] = reg(${v})`,
  },
  'two closures': { make: `${REG} ${ALL}` },
  'one closure for both': {
    make: `const reg = (v) => function (w) { if (arguments.length) v = w; return v; }; ${ALL}`,
    ...ONE,
  },
  'a closure over a list': {
    make: `const reg = (v) => { const l = [v]; return function (w) { if (arguments.length) l[0] = w; return l[0]; }; };
      ${ALL}`,
    ...ONE,
  },
  'closures made in a loop': {
    make: 'const R = []; for (let i = 0; i < 8; i++) { let v = START[i]; R[i] = { get: () => v, set: (w) => { v = w; } }; }',
  },
  'a register that is given to another function': {
    make: `${REG} ${ALL} const load = (r) => r.get(), store = (r, v) => r.set(v);`,
    get: (r) => `load(${r})`,
    set: (r, v) => `store(${r}, ${v})`,
  },
  'call and apply': {
    make: `${REG} ${ALL}`,
    get: (r) => `${r}.get.call(null)`,
    set: (r, v) => `${r}.set.apply(null, [${v}])`,
  },
  'two variables in one scope': {
    make: `const reg = (v) => { let n = 0; return { get: () => v ^ n, set: (w) => { n = n + 1 & 7; v = w ^ n; } }; }; ${ALL}`,
  },
  'a scope inside of a scope': {
    make: `const reg = (v) => { const inner = () => { let t = 0; return { get: () => v + t, set: (w) => { t = 3; v = w - 3; } }; };
      return inner(); }; ${ALL}`,
  },
  // 6 is another name for 1
  'two registers that share a scope': {
    make: `${REG} const pair = (v) => [1, 2].map(() => ({ get: () => v, set: (w) => { v = w; } })); ${ALL}
      [R[1], R[6]] = pair(a);`,
    code: [2, 1, 3, 3, 6, 2, 3, 1, 5, 4, 2, 4, 5, 2, 0, 2, 6, 3, 6, 1, 5],
  },
  'a closure that is replaced while the program runs': {
    make: `${REG} ${ALL}`,
    isMoving: true, // So the code has to say in which scope it looks
    own: 'const n = c[p++]; R[n] = reg(c[p++]);',
    code: [2, 1, 3, 7, 6, 9, 3, 1, 6, 7, 6, 12, 3, 1, 6, 4, 2, 4, 5, 2, 0, 6, 1, 5],
  },
  'a closure that is moved to another register': {
    make: `${REG} ${ALL}`,
    isMoving: true,
    own: 'const n = c[p++]; R[n] = R[c[p++]];',
    code: [2, 1, 3, 7, 6, 1, 3, 6, 2, 3, 1, 5, 4, 2, 4, 5, 2, 0, 6, 1, 5],
  },
  'objects that are replaced while the program runs': {
    make: 'const R = START.map((v) => ({ v }));',
    get: (r) => `${r}.v`,
    set: (r, v) => `${r}.v = ${v}`,
    own: 'const n = c[p++]; R[n] = { v: c[p++] };',
    code: [2, 1, 3, 7, 6, 9, 3, 1, 6, 7, 6, 12, 3, 1, 6, 4, 2, 4, 5, 2, 0, 6, 1, 5],
  },
  'an object that is moved': {
    make: 'const R = START.map((v) => ({ v }));',
    get: (r) => `${r}.v`,
    set: (r, v) => `${r}.v = ${v}`,
    own: 'const n = c[p++]; R[n] = R[c[p++]];',
    code: [2, 1, 3, 7, 6, 1, 3, 6, 2, 3, 1, 5, 4, 2, 4, 5, 2, 0, 6, 1, 5],
  },
  // What nobody can work out from one recording. Only a wrong answer that is called right is a fault here.
  'a getter and a setter': {
    make: `const reg = (v) => ({ get v() { return v; }, set v(w) { v = w; } }); ${ALL}`,
    get: (r) => `${r}.v`,
    set: (r, v) => `${r}.v = ${v}`,
    code: LONGER,
  },
  'a register that an input picks to read': {
    make: `${REG} ${ALL}`,
    own: 'R[7].set(R[1 + (a & 3)].get());',
    code: LONGER,
    isOpen: true,
  },
  'a register that an input picks to write': {
    make: `${REG} ${ALL}`,
    own: 'R[2 + (a & 3)].set(1234);',
    code: LONGER,
    isOpen: true,
  },
  'a scope that another function changes too': {
    make: `let bump; const reg = (v) => { bump ??= () => { v = v + 5 | 0; }; return { get: () => v, set: (w) => { v = w; } }; };
      const R = [START[1], 0, 4, 31, 1, 77, 0, 0].map((v) => reg(v)); [R[0], R[1]] = [R[1], R[0]];`,
    own: '[0].forEach(bump);',
    code: LONGER,
    isOpen: true,
  },
  'a register that the browser is given': {
    make: `${REG} ${ALL}`,
    own: '[12, c[p]].forEach(R[1].set);',
    code: LONGER,
    isOpen: true,
  },
  'a register that a function keeps and changes later': {
    make: `${REG} ${ALL} let kept; const keep = (r) => { if (kept) kept.set(kept.get() ^ 3); kept = r; };`,
    isMoving: true,
    own: 'keep(R[1]);',
    code: LONGER,
  },
  // This is decided before the program begins, so the registers are its inputs
  'closures that an input puts into another order': {
    make: `${REG} ${ALL} if (a & 1) [R[2], R[3]] = [R[3], R[2]];`,
    code: LONGER,
    isBefore: true,
  },
  'closures that an input puts into another order in a list of numbers': {
    make: `${REG} ${ALL} const order = [2, 3]; if (a & 1) order.reverse(); [R[2], R[3]] = order.map((n) => R[n]);`,
    code: LONGER,
    isBefore: true,
  },
  'a question before the program that chooses nothing': {
    make: `${REG} let odd = 0; if (a & 1) odd = 1; ${ALL}`,
    code: LONGER,
  },
};
const OTHERS = [0, 1, 2, 9, 77, 1000, -5, 123456789];

// What the decompiled program gives for another input, with the objects of the recording around it.
function answer(made, x) {
  const other = (v) => (v === 41 ? x : v);
  const initial = made.initial.copy();
  for (const [place, v] of initial.cells) initial.cells.set(place, other(v));
  const params = made.params.map((p) => ({ ...p, value: other(p.value) }));
  const { lines, call } = peeled({ ...made, params, initial });
  return vm.runInNewContext(`${lines.join('\n')}\n${call}`);
}

for (const [name, form] of Object.entries(FORMS))
  test(name, { skip }, async (t) => {
    const source = script(form);
    const choice = await chooseVm((await traceOf(`${source}(41)`))[0], resultOf);
    const reading = readingOf(choice);
    const isRight = /^(checked|fits|assumed)$/.test(reading.state);
    assert.ok(choice.chosen, JSON.stringify(reading));
    if (form.isOpen && !isRight) return;
    if (form.isBefore) {
      assert.equal(reading.state, 'differs', JSON.stringify(reading));
      return assert.match(reading.why.join(), /for \d+ of \d+ other inputs it gives something else/);
    }
    const { lifted, explained } = choice.chosen;
    const made = decompile(lifted, explained);
    if (process.env.SHOW)
      t.diagnostic(`${reading.state} ${JSON.stringify(explained.score)}\n${made.code}\n${reading.why}`);
    assert.ok(isRight, JSON.stringify(reading));
    for (const x of OTHERS) assert.equal(answer(made, x), vm.runInThisContext(source)(x), made.code);
    assert.equal(explained.score.explained, explained.score.opcodes);
    if (!form.isMoving) assert.doesNotMatch(made.code, /<scope|unexplained/);
  });

test('functions of several kinds stay calls of the program', { skip }, async () => {
  const source = script({
    make: `${REG} ${ALL} const add = (k) => (x) => x + k | 0, times = (k) => (x) => Math.imul(x, k);
      const F = [add(3), add(4), times(5)];`,
    own: 'const n = c[p++]; R[n].set(F[c[p++]](R[n].get()));',
    code: [2, 1, 3, 7, 1, 0, 7, 2, 1, 3, 1, 2, 7, 1, 2, 7, 6, 0, 7, 6, 2, 6, 1, 6],
  });
  const { chosen } = await chooseVm((await traceOf(`${source}(41)`))[0], resultOf);
  const { lifted, explained } = chosen;
  assert.equal(explained.score.stepsExplained, explained.score.steps);
  const { code, rests } = decompile(lifted, explained);
  assert.match(code, /t2 = mem\[2\]\(t0 \+ t1 \| 0\);/);
  // One of these functions can have a register too, which nobody proved.
  assert.match(rests.join(), /nothing else changes the variables of the closures/);
});

test(
  'a function that goes into a list takes its variables with it, whichever register it is of',
  { skip },
  async () => {
    // Through a list of its own, C1 does not know which register the program names.
    const own = (what) => `const [n] = [c[p++]]; L.push(${what});`;
    const code = [...LOOP.slice(0, -6), 7, 3, 7, 1, ...LOOP.slice(-6)];
    for (const what of ['R[n]', 'R[n].get']) {
      const source = script({ make: `${REG} ${ALL} const L = [];`, own: own(what), code });
      const { chosen } = await chooseVm((await traceOf(`${source}(41)`))[0], resultOf);
      const { rests } = decompile(chosen.lifted, chosen.explained);
      assert.match(rests.join(), /nothing else changes the variables of the closures/, what);
    }
  },
);
