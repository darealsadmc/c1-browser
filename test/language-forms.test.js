// Forms of the language as instructions of a small VM, beside those of the map in bench/language: the decompiled
// program has to answer inputs that nobody recorded, whatever way the form is written in.
import assert from 'node:assert/strict';
import test from 'node:test';
import { isHere } from '../bench/language/build.js';
import { measure } from '../bench/language/measure.js';

const skip = !isHere && 'the build and its V8 test program are not here';
const LISTS = [[[5, 3, 9], 'l'], [[2, 8, 4], 'm'], [[6, 1], 'n'], [[4, 0, 3, 2], 'o']]; // prettier-ignore
const OBJECTS = [[{ a: 1, b: 2 }, 'a'], [{ a: 3, b: 4 }, 'b'], [{ a: 5, b: 6 }, 'b'], [{ k: 7, b: 8 }, 'a']]; // prettier-ignore
const TEXTS = [['a1b22', 'l'], ['c3d', 'm'], ['77', 'n'], ['A5-6', 'o']]; // prettier-ignore
const NAMES = [
  ['a', 'l'],
  ['b', 'm'],
  ['c', 'n'],
  ['d', 'o'],
];
const NUMBERED = [[1, 'l'], [2, 'm'], [3, 'n'], [4, 'o']]; // prettier-ignore
const KEYED = [[{ k: 1 }, 'l'], [{ k: 2 }, 'm'], [{ k: 3, m: 1 }, 'n'], [{ k: 4 }, 'o']]; // prettier-ignore
const SAME_SIZE = [[{ a: 1, b: 2 }, 'l'], [{ c: 3, d: 4 }, 'm'], [{ e: 5 }, 'n'], [{ f: 6, g: 7 }, 'o']]; // prettier-ignore

/** Each of `forms` is [code, input that is recorded, that of the second recording, others…]. */
function exact(what, forms, { todo } = {}) {
  test(what, { skip, todo }, async () => {
    const marks = await measure(forms.map(([code, ...inputs]) => ({ of: code, code, inputs })));
    const others = [...marks].filter(([, { mark }]) => mark !== 'exact');
    assert.deepEqual(
      others.map(([code, { mark, why }]) => `${code}: ${mark}: ${why}`),
      [],
    );
  });
}

exact('lists made of what is in others', [
  ['[...x]', ...LISTS],
  ['[[...x], y]', ...LISTS],
  ['[...x, 1, y]', ...LISTS],
]);
exact('how much is in what is made of others', [
  // #451
  ['(() => { const l = [x.length, 2]; l.push(y); return [l.length, l]; })()', ...LISTS],
  ['(() => { const l = [y]; l[l.length] = x.length; l.push(1); return [l.length, l]; })()', ...LISTS],
  ['[...x].length + 1', ...LISTS],
  ['[[...x.entries()].length, y]', ...LISTS],
  ['[...new Set(y)].length', [0, 'aab'], [0, 'abcd'], [0, ''], [0, 'xx']],
]);
exact('arguments out of a list', [
  ['new Array(...x)', ...LISTS],
  ['new Array(y, ...x)', ...LISTS],
  ['new Array(...x, 1, y)', ...LISTS],
  ['[[y].concat(...x), y]', ...LISTS],
  ['[[y].concat(...x, 1), y]', ...LISTS],
]);
exact('objects made of what is in others', [
  ['({ ...x })', ...OBJECTS],
  ['({ a: 0, ...x, c: y })', ...OBJECTS],
  ['({ ...x, a: y })', ...OBJECTS],
  ['(() => { const { b, ...rest } = x; return [rest, b, y]; })()', ...OBJECTS],
]);
exact('regular expressions', [
  ['x.replace(/[/\\d]+/g, y)', ...TEXTS],
  ['[/a|\\//i.test(x), y]', ...TEXTS],
  ['x.split(/\\d/)', ...TEXTS],
  ['[x.search(/[1-9]/), y]', ...TEXTS],
]);
exact('what a function was called with', [
  ['((...all) => all.length * x)(x, y)', [7, 1], [8, 2], [9, 3], [10, 4]],
  ['((a, ...all) => [all, a])(x, y, 1)', ...LISTS],
  ['((a, ...all) => [all, a])(y, ...x)', ...LISTS],
  ['((...all) => { all.push(y); return all; })(...x)', ...LISTS],
  ['(function (a) { "use strict"; a = 5; return [arguments[0], arguments[1], a]; })(x, y)', ...LISTS],
  ['(function (a) { a = y; return [arguments[0], arguments[1], a]; })(x, y)', ...LISTS],
  ['(function (a, b) { arguments[1] = x; return [a, b, arguments.length]; })(y, 1)', ...LISTS],
  ['(function () { return [arguments[0], arguments.length]; })(y, ...x)', ...LISTS],
]);
// #448
exact('a built-in function in a variable', [
  ['(() => { const f = Object.keys; return [f(x), y]; })()', ...SAME_SIZE],
  ['(() => { const { stringify: f } = JSON; return [f(y), 1]; })()', ...LISTS],
  ['(() => { const f = Array.isArray; return [f(x), y]; })()', [[1], 'l'], [2, 'm'], [[3], 'n'], [4, 'o']],
  ['(() => { const f = Date.UTC; return [f(x, 1), y]; })()', [1990, 'l'], [2001, 'm'], [2020, 'n'], [1980, 'o']],
  [
    '(() => { const f = String.fromCharCode, g = Math.max; return [f(x), g(x, 70), y]; })()',
    [65, 'l'],
    [70, 'm'],
    [90, 'n'],
    [80, 'o'],
  ],
  [
    '(() => { const f = parseInt, g = Number.isInteger; return [f(x), g(x), y]; })()',
    ['5', 'l'],
    [7, 'm'],
    ['9', 'n'],
    [8, 'o'],
  ],
]);
exact('names that an object can have', [
  ['(() => { const o = { k: x }; with (o) { k = y; } return [o.k, x]; })()', ...NUMBERED],
  ['(() => { let q = 1; const o = { k: x }; with (o) { q = y; k = k + 1; } return [o.k, q]; })()', ...NUMBERED],
  ['(() => { const o = { k: x }; with (o) with ({ m: y }) { k = m; m = 1; } return [o.k, x]; })()', ...NUMBERED],
  ['(() => { const o = { k: x }; with (o) return [typeof k, y]; })()', ...NUMBERED],
]);
// A variable that holds undefined looks the same in the trace.
exact(
  'a name that nothing has, inside of with',
  [['(() => { const o = { k: x }; with (o) return [typeof k, typeof nowhere, y]; })()', ...NUMBERED]],
  { todo: true },
);
// Whether an object from outside has the name is not in the recording. #435
exact(
  'names that an object from outside can have',
  [
    ['(() => { with (x) { k = 5; } return [x.k, y]; })()', ...KEYED],
    ['(() => { with (x) { k = y; } return x; })()', ...KEYED],
    ['(() => { with (x) return [k, y]; })()', ...KEYED],
  ],
  { todo: true },
);
// #468: `{}.f(x);` is a block and no call.
exact('a method of a new object whose answer nobody uses', [
  ['(() => { const o = {}; o.__defineGetter__(x, Math.random); return [y, x]; })()', ...NAMES],
  ['(() => { const o = { ...x }; o.__defineSetter__(y, Math.abs); return y + 1; })()', ...OBJECTS],
  ['(() => { ({}).__defineGetter__(x, Math.random); return y + x; })()', ...NAMES],
]);
exact('a list that is taken apart', [
  ['(() => { const l = [y, 1]; return [2, ...l, 3]; })()', ...LISTS],
  ['(() => { for (const one of x) if (one > 7) return [one, y]; return y; })()', ...LISTS, [[1, 1, 8, 2], 'p']],
  ['(() => { const [a = 7, , ...all] = x; return [all, a, y]; })()', ...LISTS],
  ['(() => { let a = 1, b = y; [a, b] = [b, a]; return [a, b, x]; })()', ...LISTS],
  ['(() => { let t = ""; for (const one of y) t = one + t; return t; })()', [0, 'abc'], [1, 'defg'], [2, 'h'], [3, '']],
]);
// What is in the list is not in the recording, since no bytecode reads it. #435
exact(
  'a list from outside that is taken apart whole',
  [
    ['(() => { const [a, b] = x; return [b, a, y]; })()', ...LISTS],
    ['(() => { let t = ""; for (const [k, v] of Object.entries(x)) t += k + v; return [t, y]; })()', ...OBJECTS],
    ['(() => { let t = 0; for (const one of new Set(x)) t = t * 3 + one; return [t, y]; })()', ...LISTS],
    [
      '(() => { const l = []; for (const a of x) for (const b of y) l.push(a + b); return l; })()',
      [[1, 2], 'ab'],
      [[3, 4], 'cd'],
      [[5], 'efg'],
      [[6, 7, 8], 'h'],
    ],
    [
      '(() => { const [[a], { b }] = [x, y]; return [b, a]; })()',
      [[1], { b: 2 }],
      [[3], { b: 4 }],
      [[5], { b: 6 }],
      [[7], { b: 8 }],
    ],
    ['[y, ...x, 1]', ...LISTS],
    ['[...x, y, ...x]', ...LISTS],
    ['Math.max(1, ...x, 7) + y', ...LISTS],
    ['((a, b, ...all) => [all, b, a])(y, ...x, 1)', ...LISTS],
    ['(() => { let t = y; for (const one of x) t += one; return t; })()', ...LISTS],
    [
      '(() => { const l = []; for (const one of x) { if (one === 3) continue; l.push(one * 2); } return [l, y]; })()',
      ...LISTS,
    ],
    ['(() => { let t = 0; for (const [n, one] of x.entries()) t += n * one; return [t, y]; })()', ...LISTS],
  ],
  { todo: true },
);
exact('a template with a tag', [
  ['((parts, one) => parts[0] + one + parts.raw[1])`<${y}\\n`', ...LISTS],
  ['((parts, ...all) => parts.length + all.length + y)`${x}-${y}`', ...LISTS],
]);

// A thing without a name, such as `Array:3`, never gets into the code. What is not understood is unexplained.
const OPEN = [
  ['(() => { const c = [...x]; c.push(...x, 1); return [c.length, y]; })()', ...LISTS],
  ['(function () { return [arguments, y].length; })(x, 1)', ...LISTS],
  ['((parts) => [parts, y])`a`', ...LISTS],
  ['(function () { return [arguments[1], arguments.length]; })(y, ...x)', ...LISTS],
  ['(function (a) { delete arguments[0]; arguments[0] = y; return [a, arguments[0]]; })(x)', ...LISTS],
  ['(function () { return [Object.keys(arguments), y]; })(x, 1)', ...LISTS],
  ['[Object.keys(new (class { a = x; })()), y]', ...LISTS],
  ['(() => { try { null.a; } catch (e) { return [e, y].length; } })()', ...LISTS],
];
test('what is not understood is no name that the code does not know', { skip }, async () => {
  const marks = await measure(OPEN.map(([code, ...inputs]) => ({ of: code, code, inputs })));
  for (const [code] of OPEN) {
    const { mark, why } = marks.get(code);
    assert.notEqual(mark, 'wrong', `${code}: ${why}`);
    assert.doesNotMatch(why ?? '', /no valid JavaScript|is not defined/, code);
  }
});
