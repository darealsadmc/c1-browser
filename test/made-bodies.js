// Handlers that make functions with their own variables, for the VMs of test/one-instruction.js: `x` is a list, `y` a
// number, and `r[t]` takes the result.
import { randomFrom } from '../src/chosen-inputs.js';

export const RIGHT = {
  'a value': 'r[t] = x.filter((one) => one > y);',
  'a value and a function of its own': 'r[t] = x.map((one, n) => plus(one) * y + n);',
  'two values': 'const k = y * 2; r[t] = x.filter((one) => one > y && one < k);',
  'some and every': 'r[t] = x.some((one) => one > y) + "," + x.every(function (one) { return one > y; });',
  'find and its kin': 'r[t] = x.find((one) => one > y) + "," + x.findIndex((one) => one > y);',
  'reduce with a beginning': 'r[t] = x.reduce((sum, one) => sum + one * y, 0);',
  'reduce without one': 'r[t] = x.reduce((sum, one) => (sum * y + one) % 1000);',
  sort: 'r[t] = x.map((one) => one + y).sort((a, b) => (a % y) - (b % y) || a - b);',
  'a variable that it changes': 'let sum = 1; x.forEach((one) => { sum += one * y; }); r[t] = sum;',
  'two variables that it changes':
    'let sum = 0, times = 0; x.forEach((one) => { if (one > y) { sum += one; times++; } }); r[t] = sum + "," + times;',
  'a variable that is in a short form':
    'let k = 0; r[t] = x.map((one) => { k += one; return JSON.stringify({ k, y }); });',
  'the name of the object that holds it': 'let box = 0; x.forEach((one) => { box = box * 3 + one; }); r[t] = box;',
  'a function inside of the function': 'r[t] = x.map((one) => x.filter((two) => two > one + y).length);',
  'a name that it has for itself': 'r[t] = x.map((one) => { const y = one * 2; return y; }).concat(y);',
  'functions that are made in a loop':
    'const all = []; for (let i = 0; i < 3; i++) all.push((one) => one * i + y); r[t] = all.map((f, n) => f(x[n % x.length]));',
  'each round of a loop':
    'const all = []; for (let i = 0; i < 2; i++) all.push(x.map((one) => one * i + y)); r[t] = all;',
};

// Here the function does more than its text and its values say, or something else happens to its variables. The program
// may stop there, but it may not give anything else.
export const REST = {
  'it reads the program': ['r[t] = x.map((one) => one + c[p - 1]);'],
  'it moves the position': ['x.forEach(() => { p++; }); p -= x.length; r[t] = y;'],
  'it writes a register': ['x.forEach((one, n) => { if (n < 1) r[2] = one; }); r[t] = y;'],
  'it would read a register for another input': ['r[t] = x.map((one) => (one > 35 ? r[2] : one) + y) + r[1];'],
  'it reads a register': ['r[t] = x.map((one) => one + r[2]);'],
  'its variable changes before the call': ['let k = y; const f = (one) => one * k; k += 1; r[t] = x.map(f);'],
  'its variable gets its value later': ['var f = (one) => one * k; var k = y; r[t] = x.map(f);'],
  'another function changes its variable': [
    'let k = 1; const more = () => { k++; }; r[t] = x.map((one) => { more(); return one * k + y; });',
  ],
  'another argument changes its variable': ['let k = 1; r[t] = x.reduce((sum, one) => sum + one * k, (k = y));'],
  'a method of the script has such a name': [
    'let k = y; const own = { map(f) { keep = f; return 0; } }; own.map((one) => one * k); k++; r[t] = x.map(keep);',
    'let keep;',
  ],
  'a function inside of it is kept': [
    'let k = 0; const all = []; x.forEach((one) => { all.push(() => one * k); k += y; }); r[t] = all.map((f) => f());',
  ],
  arguments: ['r[t] = (function (u, w) { return x.map((one) => one * u + w + arguments.length); })(y, 3);'],
  'values for missing arguments': ['r[t] = ((u, w = u + 1) => x.map((one) => one * u - w))(y);'],
  this: ['r[t] = (function (u, w) { return x.map((one) => one * u + w + this.k); }).call({ k: y }, 2, 3);'],
};

// Ways to make and to call one that Rust has to see as JavaScript does. Nothing is said of what the program gives.
const [HERE, KEEP] = ['globalThis.here = 1;', 'const keep = [];'];
export const MORE = {
  'it calls a function that stands behind it': [
    'for (let n = 0; n < 2; n++) { if (n) r[t] = x.map((one) => far(one) + y); far = (w) => w + here; }',
    `${HERE} let far;`,
  ],
  'it holds a function that nobody can write down': [
    'keep.push((one) => far(one) + y); r[t] = y;',
    `${HERE} ${KEEP} const far = (w) => w + here;`,
  ],
  'a function of a function inside of it reads a register': [
    'r[t] = x.map((one) => { const go = (w) => { const on = (z) => z + r[2]; return on(w) + y; }; return go(one); });',
  ],
  'it reads a register while it goes through names': [
    'r[t] = x.map((one) => { let q; for (q in { a: 1 }) one += r[2]; return one + y + q.length; });',
  ],
  'it is made before its variable has a value, in a loop': [
    'for (let n = 0; n < 2; n++) { keep.push((one) => one * far + y); let far = n + y; if (!n) r[t] = keep.at(-1)(far); }',
    KEEP,
  ],
  'it runs the interpreter again': [
    'r[t] = x.map((one) => (typeof y !== "number" && one === 5 ? y([7], 2, 3).length : one) + 1);',
    '',
    (own) => `const run = ${own}; run([5, 12, 7, 30], 6, run)`,
  ],
  'it is an instruction itself': [
    `const far = [y]; if (typeof H === 'object' && !H[4]) { H[4] = () => { far.push(2); }; c.splice(p, 0, 4); } r[t] = far;`,
  ],
  'it reads what an object holds': ['const box = { all: r }; r[t] = x.map((one) => box.all.length + one);'],
  'a function that the program looks up changes its variable': [
    'all[y % 2](y); r[t] = x.map((one) => one + table.length);',
    'let table = [1]; const all = [(w) => { table = [w, 2]; }, () => 1];',
  ],
  'it reads what was taken out of a list': ['x.pop(); r[t] = [1].map((one) => x[3] ?? one + y);'],
  'a function of the program has the name of one of the language': [
    'const own = { map: (one) => one + y }; r[t] = own.map(4) + own.map.call(null, 5);',
  ],
  'the program calls one that goes through names': [
    'own.go ??= (one) => { let q; for (q in { a: 1 }) one += y; return one + q.length; }; r[t] = own.go(4);',
    'const own = {};',
  ],
};

// Handlers that make functions of their own variables and hand them to the language, to others or keep them. What such
// a function uses was seen in some of them only when it ran, when its maker ran, or in another call of that one.
export function madeOf(seed) {
  const next = randomFrom(seed);
  const below = (n) => next() % n;
  const any = (all) => all[below(all.length)];
  const own = () => any(['y', 'y', 'k', 't', 'x.length', 'own', 'word.length', 'plus(y)', 'last', '7', 'n']);
  const shared = () =>
    any(['long.length', 'table[0]', 'mark', 'mark', 'abs(y)', 'tied(1)', 'r[1]', 'c[1]', 'texts[1].length']);
  const used = () => (below(4) ? own() : shared());
  // Some programs only make functions that call others or keep some.
  const isNarrow = below(3) === 0;
  const does = () => any(isNarrow ? [calls, calls, keeps] : [simple, simple, nested, calls, keeps])();
  const simple = () =>
    any([
      () => `one + ${used()}`,
      () => `one * ${used()} - ${used()}`,
      () => `(one > 9 ? ${used()} : ${used()})`,
      () => `{ sum += one * ${used()}; return sum; }`,
      () => `{ let q; for (q in { a: 1 }) one++; return one + ${used()} + q.length; }`,
    ])();
  const nested = () =>
    any([
      () => `x.filter((two) => two > one + ${used()}).length`,
      () => `{ let far = one; return (() => far + ${used()})() + ${used()}; }`,
      () => `{ const more = (w) => w + y + ${used()}; return more(one) + inner(one); }`,
      () => `{ const all = [1].map((two) => two + one + ${used()}); return all[0]; }`,
      () =>
        `{ const go = (w) => { const on = (z) => z + ${shared()}; return on(w) + k; }; return go(one) + ${own()}; }`,
      () => `{ const far = one + 1; lost.push(late); function late(w) { return w + far + ${own()}; } return far; }`,
    ])();
  const wide = `{${' '.repeat(60)}/*here*/`;
  const calls = () =>
    any([
      () => `${any(['early', 'after', 'held', 'inner', 'zero', 'zero'])}(one) + ${own()}`,
      () => `${wide} return other(one) + ${own()}; }`,
    ])();
  const keeps = () =>
    any([
      () => `{ lost.push(() => one + ${used()}); return ${used()}; }`,
      () => `{ lost.push((w) => w + mark + ${own()}); return here + mark; }`,
      () => `{ if (one > 6) lost.push(() => ${used()}); return [].map((two) => two + one + ${used()}).length; }`,
    ])();
  const inside = () => `{ 'use strict'; return (() => (this ? 0 : one) + ${own()})(); }`;
  const made = () =>
    any([
      () => `(one) => ${does()}`,
      () => `(one) => ${does()}`,
      () =>
        `function (one) ${any([inside(), `{ return ${used()} + one; }`, `{ return (() => one + arguments.length)(); }`])}`,
    ])();
  const call = () =>
    any([
      () => `r[t] = x.${any(['map', 'filter', 'some', 'find', 'forEach', 'flatMap'])}(${made()});`,
      () => `r[t] = x.map(${made()}).map(${made()});`,
      () => `r[t] = x.reduce((sum, one) => sum + one * ${used()}, ${own()});`,
      () => `kept = ${made()}; r[t] = kept(y);`,
      () => `r[t] = x.map(kept);`,
      () => `lost.push(${made()});`,
      () => `if (y > 5) lost.push(${made()}); else mark = y;`,
      () => `r[t] = [].map(${made()}).length;`,
      () => `r[t] = own_.map(${made()});`,
      () => `F.push(${made()}); r[t] = ${any(['F[c[p++] % F.length](k)', 'x.map(F[F.length - 1])'])};`,
      () => `for (let n = 0; n < 2; n++) { r[t] = x.map((one) => one * n + ${used()}); }`,
      () => `for (let n = 0; n < 2; n++) { let far = n + y; F.push(() => far + ${used()}); r[t] = F.at(-1)(); }`,
      () => `{ const all = [1, 2].map((n) => (one) => one * n + ${own()}); r[t] = x.map(all[1], all[${below(2)}]); }`,
      () => `try { throw y; } catch (e) { lost.push((one) => one + e + ${used()}); if (y > 4) r[t] = e; }`,
      () => `{ const all = [1, 2].map((n) => { try { throw n; } catch (e) { return (one) => one + e + ${own()}; } });
        r[t] = x.map(all[1], all[0]); }`,
      () =>
        `{ const get = () => y + ${used()}, o = {}; Object.defineProperty(o, 'a', { get }); held(get); r[t] = o.a; }`,
      () =>
        `for (let m = 0; m < 2; m++) try { throw m; } catch (e) { lost.push((one) => one + e + ${used()}); r[t] = e; }`,
      () => `try { throw y; } catch (e) { r[t] = x.map((one) => one + e + ${used()}); }`,
      () => `long = '${any(['a', 'ab', 'abcd'])}'.repeat(${any([60, 101, 120])}); r[t] = x.map(() => long.length);`,
      () => `long = '${'z'.repeat(any([198, 205, 215]))}'; r[t] = x.map((one) => one + long.length);`,
      () => `table = ${any(['c', 'x', 'r', '[1, 2]', 'x.slice()', 'X[y % 3]', 'X[1]', 'c[0]', 'texts'])};`,
      () => `r[4] = ${any(['[1, 2]', 'x', 'c'])}; table = r[4]; r[t] = x.map((one) => one + table[0]);`,
      () => `r[t] = x.map((one) => one + table[0]);`,
      () =>
        `abs = ${any(['Math.abs', 'plus', 'tied', 'hold', 'hold', '(w) => w + y'])}; r[t] = x.map((one) => abs(one) + ${own()});`,
    ])();
  const body = () => `const x = X[c[p++] % 3], y = c[p++], t = 2 + c[p++] % 3; let k = y + 1, sum = 0, n = 2;
      const own = y * 2, word = 'ab', last = r[t]; const inner = (w) => w + ${used()}, held = (w) => ${any(['w', 'w + k', 'w + X.length'])};
      ${call()} ${call()} ${any([call, () => ''])()} ${any(['k = 5;', '', '', 'after = (w) => w + here;'])}`;
  const far = `let mark = 3, long = 'cd'.repeat(${any([99, 101, 110])}), table = ${any(['[3, 4]', 'given'])}, abs = Math.abs, after = (w) => w;
    const lost = [], plus = (w) => w + 1, tied = plus.bind(null, 2), texts = ['ab', 'ef'.repeat(105)], early = (w) => w + here, zero = (0, eval)('(w) => w + 1');
    const other = (0, eval)(' '.repeat(00000) + '(w) => w + here');`;
  const start = `const X = [[5, 12, 7], [1, 2], [40, 3, 9]], r = [1, 2, 3, 4, 5], F = [(w) => w]; let p = 0, kept = (w) => w; const hold = tied;
    const own_ = { map(f) { kept = f; return f(1); } };`;
  const rounds = `for (let i = 0; i < ${any([4, 9, 14])}; i++)`;
  const [a, b, d] = [body(), body(), body()];
  const run = below(2)
    ? `${rounds} { switch (c[p++] % 3) { case 0: { ${a} break; } case 1: { ${b} break; } default: { ${d} } } }`
    : `const H = [() => { ${a} }, function () { ${b} }, () => { ${d} }]; ${rounds} H[c[p++] % 3]();`;
  const given = 'new Uint8Array(400).map((_, n) => (n * 7 + (n >> 3)) % 11)';
  // Functions that are called when the program is over
  const after = any(['', '', '.concat(lost.map((f) => f(2)))']);
  const text = `globalThis.here = 1; (function (given) { ${far} return (function (c) { ${start} ${run} return r; })(given)${after}; })(${given});`;
  // A function of another script, at the same place in it as one that calls it
  return text.replace('00000', String(Math.max(0, text.indexOf('/*here*/') - 30)).padEnd(5));
}
