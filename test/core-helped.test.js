// The helpers of the lift in Rust say the same as those in JavaScript. test/core-walk.test.js compares them in the way
// 'with the helpers of the lift' on all its programs; here are the forms that those do not have.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { randomFrom } from '../src/chosen-inputs.js';
import { isOfLanguage } from '../src/language-functions.js';
import { traceOf } from '../src/step-traces.js';
import { skip as noCore } from './core.js';
import { compared, FOR_PROGRAMS, WAYS } from './core-walk.js';
import { skip as noHook } from './hook.js';

// Addresses that were counted in all ways, also with what is none: a factor that is no whole number, taken bits.
export const ADDRESSES = `(function (list) { const p = new Uint8Array([3])[0];
  const at = [p + 1, 1 + p, p - 1, 1 - p, p * 4 + 1, 4 * p, p * 0.5, p * -2, p * 65536, p * 65537, p << 2, 2 << p, p << 17, (p << 2) | 1,
    (p << 2) | 4, (p * 4) | 3, (p * 4) | 7, p | 0, 5 | p, (p << 1) + p, p + (p << 3), p * 3 + p * 2, p * 3 + (p + 1) * 3, +p, +(p + 2), -p,
    (p << 0) + p, p * 0 + p, (((p << 1) | 1) << 1) | 1, ((p << 1) | 1) * 3, (p | 1) + 1, (p + 1) | 1, p | -1];
  let sum = 0;
  for (let n = 0; n < at.length; n++) sum += list[at[n]] | 0;
  const held = { q: p }; held.r = held.q * 2 + 1; sum += list[held.r] | 0; held.q++; sum += list[held.q] | 0;
  return sum + (list[p + 1] | 0) + (list[(p << 1) + p] | 0) + (list[(p << 2) | 1] | 0) + (list[(p * 4) | 7] | 0) + (list[(p << 2) | 4] | 0) + (list[p * 3 + p * 2] | 0) +
    (list[p - 1] | 0) + (list[1 - p] | 0) + (list[4 * p] | 0) + (list[2 << p] | 0) + (list[+p] | 0) + (list[p * 0.5] | 0) + (list[(((p << 1) | 1) << 1) | 1] | 0) + (list[p | 0] | 0);
})(new Array(40).fill(7));`;
// What an interpreter reads ahead, looked up in a text of its code and in one that is made while it runs.
export const ALPHABET = `(function (starts) { const code = [3, 1, 4, 1, 5, 2, 6, 5, 3, 5, 0, 2, 4, 1, 3, 2, 1, 0, 2, 3];
  let abc = 'abcdefgh', five = 5, dated = 'abcdefg' + (Date.now() % 2), p = starts[0], sum = 0;
  const change = (to) => { abc = to; five = to.length; dated = to; };
  for (let n = 0; n < 14; n++) {
    const op = code[p], a = abc.charCodeAt(code[p + 1]), b = code[p + 1] + five, c = dated.charCodeAt(code[p + 2]);
    const d = code[p + n % 3] + five, e = abc.charCodeAt(code[p + 1] + 1);
    p = p + 1; sum += op + a + b + c + d + e;
    if (n === 9) change('hgfedcba');
  }
  return sum; })(new Uint8Array([1]));`;
// Random programs of what the helpers have a rule for: values that nobody knows before, in registers, lists,
// objects and variables of the page, functions of the language that change what they get or leave it, and functions in
// one another.
const START = `var w = { k0: 2, k1: 1, deep: { k1: 5 } };
  var page = 1; const bytes = new Uint8Array([3, 1, 200, 7]);
  const helper = (list, v) => { list[0] = v; list[1]++; return list; }, give = (v) => v, bound = helper.bind(null, [1, 2]);`;
export function programOf(seed) {
  const next = randomFrom(seed);
  const below = (n) => next() % n;
  const any = (all) => all[below(all.length)];
  let count = 0;
  const statements = (n, depth) => {
    const values = ['v0', 'v1', 'v2', 'v3', 'v4', 'a', 'b', 'c0', 'c1', 'c2'];
    const [v, l, o, c] = [
      () => any(values),
      () => any(['l', 'm', 'own']),
      () => any(['o', 'w', 'mine']),
      () => below(6),
    ];
    const op = () => any(['+', '+', '+', '-', '*', '<<', '|', '&', '^', '%']);
    // prettier-ignore
    const lines = [
      () => `${v()} = ${v()} ${op()} ${v()};`, () => `${v()} = ${v()} ${op()} ${c()};`, () => `${v()} = ${c()} ${op()} ${v()};`,
      () => `${v()} = (${v()} << ${c()}) ${op()} ${v()};`, () => `${v()}++;`, () => `${v()} = 'xyz'[${c()}];`, () => `${v()} = +${v()};`,
      () => `${v()} = ${l()}[${v()} & 3];`, () => `${v()} = ${l()}[${v()} ${op()} ${c()}];`, () => `${l()}[${v()} & 3] = ${v()};`, () => `${l()}[${c()}]++;`,
      () => `${v()} = ${o()}.k${below(3)};`, () => `${o()}.k${below(3)} = ${v()};`, () => `${o()}.k${below(3)}++;`, () => `${o()}.deep = ${any(['o', 'l', 'm', 'mine'])};`,
      () => `${v()} = (${o()}.deep ?? {}).k1;`, () => `(${o()}.deep ?? {})[${below(3)}] = ${v()};`, () => `${v()} = (${o()}.deep ?? [])[${below(3)}];`,
      () => `${v()} = bytes[${v()} & 3];`, () => `bytes[${c()}] = ${v()};`, () => `${v()} = String(${v()}).charCodeAt(${below(2)});`, () => `${v()} = ${v()} + 'q';`,
      () => `${l()}.${any(['reverse', 'sort', 'slice', 'shift', 'join', 'keys', 'pop'])}();`, () => `${l()}.push(${v()});`, () => `${v()} = ${l()}.at(${c()});`,
      () => `${l()}.push.call(${l()}, ${v()});`, () => `${l()}.push.apply(${l()}, [${v()}, 2]);`, () => `Reflect.apply(${l()}.push, ${l()}, [${v()}]);`,
      () => `[1].${any(['forEach', 'map'])}([].reverse, ${l()});`, () => `${l()}.${any(['at', 'push'])}.bind(${l()})(${c()});`, () => `Function.prototype.call.call([].push, ${l()}, ${v()});`,
      () => `Object.assign(${o()}, { k1: ${v()} });`, () => `new Set().add(${l()});`, () => `new Map().set('a', ${o()});`, () => `new Set(${l()});`, () => `new Map([[1, ${v()}]]).get(1);`,
      () => `new WeakMap().set(${o()}, 1);`, () => `sets.add(${l()});`, () => `maps.set(1, ${o()});`, () => `Object.freeze({ a: ${o()} });`, () => `Object.create(${o()});`,
      () => `${v()} = Math.${any(['max', 'abs', 'floor', 'random', 'hypot'])}(${v()});`, () => `${v()} = Date.now() % 9;`, () => `${v()} = ${any(['Number', 'parseInt', 'isFinite', 'isNaN'])}(${v()});`,
      () => `${v()} = Math.${any(['max', 'abs', 'imul'])}(${l()}, ${v()});`, () => `${v()} = ${any(['Number', 'isFinite', 'isNaN', 'String'])}(${l()});`, () => `new Number(${l()});`,
      () => `new String(${o()});`, () => `Function.prototype.call.call([].at, ${l()}, 0);`, () => `Reflect.apply(Function.prototype.call, [].at, [${l()}, 0]);`,
      () => `bound.call(null, ${l()});`, () => `bound(${l()});`, () => `[1, 2].forEach(give, ${l()});`, () => `[1].map(bound);`, () => `page = ${c()};`, () => `${v()} = page;`,
      () => `globalThis.page = ${c()};`, () => `${v()} = ${c()};`, () => `${l()}[${below(3)}] = ${c()};`, () => `${o()}.k${below(3)} = ${c()};`, () => `{ const t = l[0]; l[0] = l[1]; l[1] = t; }`,
      () => `if (c${below(3)} > ${c()}) ${v()} = ${c()};`, () => `if ('xyz'[${c()}] === ${v()}) ${v()}++;`, () => `if (${o()}.k${below(3)}) ${v()}++;`,
      () => `${l()} = [${c()}, ${c()}, ${c()}];`, () => `${l()} = [${c()}, ${v()}, 'z', null];`, () => `${l()} = [];`, () => `${l()}[${l()}.length] = ${v()};`,
      () => `${l()}[${l()}.length - ${below(3)}] = ${c()};`, () => `${v()} = ${l()}[${l()}.length - ${1 + below(2)}];`, () => `${v()} = ${l()}.length;`, () => `${l()}.length = ${below(4)};`,
      () => `${l()}.length--;`, () => `${l()}.push(${c()}, ${v()}); ${v()} = ${l()}.pop();`, () => `${l()}.splice(${below(2)}, 1);`, () => `{ const t = [${c()}, ${c()}]; t.push(${v()}); ${v()} = t.length; t.length = 1; ${v()} = t[0] + t.length; }`,
      () => `{ const t = [${c()}, -0, true, 'k']; for (const n of [0, 1]) ${v()} = t[n]; ${any(['t[1] = 5;', 't.at(0);', 't.sort();', ''])} ${v()} = t[1]; }`,
      () => `{ const t = ${l()}; t[t.length] = 1; t[t.length] = ${v()}; t.length -= 2; ${v()} = t[${below(4)}]; }`,
      () => `helper(${l()}, ${v()});`, () => `helper.bind(null, ${l()})(${v()});`, () => `helper.bind(null, ${l()});`, () => `${v()} = give(${v()});`, () => `helper.call(null, ${l()}, ${v()});`,
      () => `helper.apply(null, [${l()}, ${v()}]);`, () => `page = ${v()};`, () => `${v()} = page + ${c()};`, () => `page++;`, () => `globalThis.page = ${v()};`, () => `globalThis['page']++;`,
      () => `globalThis.late${below(2)} = ${v()};`, () => `${v()} = typeof late0 === 'undefined' ? 1 : late0;`, () => `if (${v()} > ${v()}) ${v()} = ${v()};`, () => `if (${v()}) ${l()}[0] = 1;`,
      () => `for (let i = 0; i < 3; i++) ${v()} = ${v()} + i;`, () => `${v()} = ((n) => { c2 = n; page = n; return (() => n + 1)(); })(${v()});`,
    ];
    const inner = () => {
      const [name, given] = [
        `f${count++}`,
        any([
          `${v()}, ${v()}, ${l()}, ${o()}`,
          `Math, JSON, [1, 2], { k1: 5, deep: { k1: 6, deep: [7] } }`,
          `5, 'x', [1, ${v()}], { k0: ${v()} }`,
          `7, 8, l, o`,
        ]),
      ];
      return `${v()} = (function ${name}(a, b, l, o, math) { let own = [${v()}, ${c()}, 3], mine = { k0: ${v()}, k1: 2 };
        let q = a * 2 + 1; ${statements(8 + below(8), depth + 1)} q = math.abs(q) + a; return ${v()}; })(${given}, Math);`;
    };
    return Array.from({ length: n }, () => (depth < 4 && below(9) === 0 ? inner() : any(lines)())).join('\n');
  };
  const passed = any(['', 'Math', 'page', '4, w', `[1, 2], { k1: 3, deep: { k1: 4, k0: 'x' } }`]);
  return `${START} (function (x, y) { let c0 = 1, c1 = x, c2 = 3; (() => c0 + c1 + c2)(); const sets = new Set(), maps = new Map(); let a = bytes[0], b = 'b', l = [1, 2, 3], m = [4, bytes[1], 'x'], w = { k0: 1, deep: [5] },
    o = { k0: bytes[2], k1: 'y', deep: w }, own = [7, 8], mine = {}, v0 = bytes[3], v1 = '12', v2 = Date.now() % 5, v3 = 4, v4 = b.length;
    if (y) { v0 = y.k1; v1 = (y.deep ?? {}).k1; } if (x) v2 = x[0];
    ${statements(30, 0)} })(${passed});`;
}
// Views of one memory, made in every order, with places that fit and that do not.
export function viewsOf(seed) {
  const next = randomFrom(seed);
  const below = (n) => next() % n;
  const any = (all) => all[below(all.length)];
  const kinds = ['Int8', 'Uint8', 'Uint8Clamped', 'Int16', 'Uint16', 'Int32', 'Uint32', 'Float32', 'Float64'];
  const [views, buffers, lines] = [['v0'], ['b0'], ['const b0 = new ArrayBuffer(64), v0 = new Uint8Array(32);']];
  for (let n = 1; n < 26; n++) {
    const make = any([
      () => `new ${any(kinds)}Array(${any(buffers)}${any(['', ', 0', ', 8', ', 16'])})`,
      () => `new DataView(${any(buffers)}${any(['', ', 8'])})`,
      () => `${any(views)}.subarray?.(${any(['', '0', '1', '2', '-1'])}) ?? v0`,
      () => `new ${any(kinds)}Array(${any(['8', '[1, 2, 3]', any(views)])})`,
      () => null,
    ])();
    if (make) lines.push(`const v${n} = ${make};`);
    else lines.push(`const b${n} = ${any(views)}.buffer;`);
    (make ? views : buffers).push(`${make ? 'v' : 'b'}${n}`);
    const v = any(views);
    lines.push(any([`${v}[0] = ${n};`, `${v}[1] = v0[0] + 1;`, `v0[${below(4)}] = ${v}[0] | 0;`]));
  }
  return `(function () {\n${lines.join('\n')}\n})();`;
}
// Small interpreters that keep their position in every kind of place and read their program in every way: ahead, in
// steps of several places, in pieces, from its end, and out of a text. Some write over it, and some start themselves.
export function machineOf(seed) {
  const next = randomFrom(seed);
  const below = (n) => next() % n;
  const any = (all) => all[below(all.length)];
  const [p, setup] = any([
    ['p', 'let p = from;'],
    ['p', 'let p = from; const at = () => p, move = (n) => { p = n; };'],
    ['m.p', 'const m = { p: from, r: 1 };'],
    ['m[2]', 'const m = [5, 1, from];'],
    ['calls[depth]', 'const calls = [9, from]; let depth = 1;'],
  ]);
  const by = any([1, 1, 1, 2, 3]);
  const at = (n) => {
    const place = by === 1 ? p : any([`${p} * ${by}`, by === 2 ? `(${p} << 1)` : `(${p} * 2 + ${p})`]);
    return n ? `${place} + ${n}` : place;
  };
  const size = any([4, 8]);
  const shift = size === 4 ? 2 : 3;
  const [low, high] = [(a) => any([`(${a}) & ${size - 1}`, `(${a}) % ${size}`]), (a) => `(${a}) >> ${shift}`];
  const last = below(3) + 1;
  const read = any([
    (a) => `code[${a}]`,
    (a) => `code[${a}]`,
    (a) => `pages[${high(a)}][${low(a)}]`,
    (a) => `pages.at(${high(a)})[${low(a)}]`,
    (a) => `Reflect.get(pages, ${high(a)})[${low(a)}]`,
    (a) => `pages[other & 1][${low(a)}]`,
    (a) => `pages.at(other & 1)[${low(a)}]`,
    (a) => `code[code.length - ${last} - (${a})]`,
    (a) => `code[code.length - 1 - (${a})] + code[code.length - 2 - (${a})]`,
    (a) => `code[(code.length + ${last}) - 6 - (${a})]`,
    (a) => `code.at(-${last} - (${a}))`,
    (a) => `code[code.length + (-1 - (${a}))] + code[code.length + 1 + (-2 - (${a}))]`,
    (a) => `code[${a}] + five`,
    (a) => `code[${a}] + dated.charCodeAt(code[${a}] & 3)`,
    (a) => `text.charCodeAt(${a})`,
    (a) => `ABC.indexOf(text[${a}])`,
    (a) => `ABC.charCodeAt(code[${a}] & 7)`,
    (a) => `ABC.charCodeAt(code[${a}] & 7)`,
    (a) => `ABC[code[${a}] & 7].charCodeAt(0)`,
    (a) => `flat.slice((${a}) >> ${shift} << ${shift})[${low(a)}]`,
    (a) => `flat.toSpliced(0, (${a}) >> ${shift} << ${shift})[${low(a)}]`,
  ]);
  const operand = () =>
    read(any([at(0), at(1), at(1), at(2), `${p} + 1`, `${p} - 1 & 15`, 'q', 'q + 1', 'z', 'z + 1']));
  const [v, w] = [() => any(['a', 'b', 'c', 'op', 'q', 'k']), () => any(['a', 'b', 'c', 'k', 'other'])];
  const line = () =>
    any([
      () => `${w()} = ${operand()};`,
      () => `${w()} = ${operand()};`,
      () => `${w()} = ${operand()} ${any(['^', '+', '&'])} ${any([3, v()])};`,
      () => `${w()} = ${operand()} | ${operand()} << 8;`,
      () => `${w()} = op ${any(['& 15', '>> 4', '^ 3', '+ op', `+ ${v()}`])};`,
      () => `${w()} = Math.max(${v()}, ${any([2, v()])});`,
      () => `${w()} = Number.parseInt(${any(['ABC[1]', 'ABC[k & 7]', `text[${at(0)}]`])}, 36);`,
      () => `${w()} = Date.now() % 3 + ${v()};`,
      () => `${w()} = peek(${any(['stack', 'code', 'pages'])}) + poke(own);`,
      () => `poke(own); own = { r: ${v()} };`,
      () => `{ const old = own; own = { r: ${v()} }; ${w()} = poke(old); }`,
      () => `q = ${any([p, at(0), at(1), 'q + 1', `${p} + 1`])};`,
      () => `z = ${below(3)}; ${w()} = z + ${v()};`,
      () => `stack.push(${any([v(), v(), p, at(1)])});`,
      () => `${w()} = stack[stack.length - 1] | 0;`,
      () => `${w()} = stack.pop() | 0;`,
      () => `code[${any([at(1), at(0), `${p} + 7 & 31`])}] = ${any([v(), 5])};`,
      () => `ABC = ${any([`'klmnopqr'`, 'ABC + k'])}; ${w()} = ABC.length;`,
      () => `${w()} = ((x) => x + ${p} + ${any(['a', 'q'])})(${v()});`,
      () => `${w()} = String.fromCharCode(${v()} & 63).charCodeAt(0);`,
      () => `if (n === ${below(5)} && deep < 2) ${w()} = run(${any([below(4), 'q & 3', `${p} & 7`])}, deep + 1);`,
    ])();
  const lines = (n) => Array.from({ length: n }, line).join('\n      ');
  const step = any([1, 1, 2]);
  const forward = [
    `${p}++;`,
    `${p} += ${step};`,
    `${p} = (${p} + ${step}) % 9;`,
    `${p} = q + 1 & 7;`,
    `${p} = op + n & 7;`,
    `${p} = ${read(at(1))} & 7;`,
  ];
  const numbers = `[${Array.from({ length: 64 }, () => below(64))}]`;
  return `(function (starts) { let ABC = 'abcdefgh'; const text = 'abcdefghhgfedcbaabcdefghabcdabcdefabcdefghhgfedcbaabcdefghabcdabcdef';
  const code = ${any([numbers, `new Uint8Array(${numbers})`])}; const pages = [], flat = Array.from(code);
  for (let i = 0; i < 64; i += ${size}) pages.push(Array.from(code.slice(i, i + ${size})));
  let five = 5, dated = 'abcd' + (Date.now() % 2); ${'(() => 0)(); '.repeat(below(4))}
  const peek = (o) => o.length, poke = (o) => { o.r++; return ((x) => x.r)(o); };
  function run(from, deep) {
    let own = { r: 1 };
    ${setup} const stack = [1, 2]; let a = 1, b = 2, c = 3, k = 4, q = from, other = 1, z = 0;
    for (let n = 0; n < 9; n++) {
      ${any(['', '', line()])}
      let op = ${read(at(0))};
      ${any(['', forward[0]])}
      switch (op & 3) {
        case 0: ${lines(4)} break;
        case 1: ${lines(4)} break;
        default: ${lines(5)}
      }
      ${any(forward)}
      ${lines(2)}
    }
    return a + b;
  }
  run(starts[0], 0); run(${below(5)}, 1); run(starts[1], 0); run(starts[0] + 1, 1);
  })(new Uint8Array([0, 1]));`;
}
// What functions of the language do to lists, with every kind of argument, and lists of which nothing is known.
export function changesOf(seed) {
  const next = randomFrom(seed);
  const below = (n) => next() % n;
  const any = (all) => all[below(all.length)];
  const list = () => any(['a', 'a', 'b', 't', 't', 'f', 'c', 'u']);
  const n = () => any(['0', '1', '2', '3', '-1', '-2', '9', 'k', 'undefined', '1.5', `'1'`, 'null']);
  const v = () => any(['7', '-7', '300', `'x'`, `'10'`, 'k', 'null', 'undefined', '1.5', 'o', '-0', 'true', 'NaN']);
  const some = (one, most) => Array.from({ length: below(most + 1) }, one).join(', ');
  const [fills, places] = [() => `fill(${[v(), some(n, 2)].filter(Boolean)})`, () => `copyWithin(${some(n, 3)})`];
  const method = () =>
    any([
      fills, places, () => 'reverse()', () => 'sort()', () => 'sort((x, y) => x - y)', () => `set?.(${list()}${any(['', ', 1', ', 0'])})`,
      () => `set?.([${some(v, 3)}], ${any(['0', '1', '2'])})`, () => 'shift?.()', () => `unshift?.(${some(v, 3)})`, () => `splice?.(${[n(), any(['0', '1', '2', '9']), some(v, 3)].filter(Boolean)})`,
      () => `splice?.(${some(n, 2)})`, () => `${any(['splice', 'fill', 'copyWithin'])}?.(...[${n()}, 1, 2])`,
    ])(); // prettier-ignore
  const borrowed = () => any(['splice', 'fill', 'reverse', 'sort', 'unshift', 'shift', 'copyWithin']);
  const line = () =>
    any([
      () => `${list()}.${method()};`, () => `${list()}.${method()};`, () => `${list()}.${method()};`, () => `${list()}[${any(['0', '1', '2', '5'])}] = ${v()};`,
      () => `s += ${list()}[${any(['0', '1', '2', '3', 'k'])}] | 0;`, () => `[].${borrowed()}.call(${list()}${any(['', ', 1', ', 1, 2', ', 0, 1, 5'])});`,
      () => `[].${borrowed()}.apply(${list()}${any(['', ', [1, 2]', ', b', ', [0, 1, 6]'])});`, () => `Reflect.apply([].${borrowed()}, ${list()}, [${some(n, 3)}]);`,
      () => `${any(['a', 'b', 'c'])}.length = ${below(6)};`, () => `delete ${any(['a', 'b', 'o'])}[${below(4)}];`, () => `Object.assign(${any(['a', 'o'])}, [${some(v, 2)}]);`,
      () => `Object.defineProperty(${any(['a', 'o'])}, ${any(['0', `'k'`, '3'])}, { value: ${v()}, writable: true, configurable: true });`, () => `Object.defineProperties(o, {});`,
      () => `crypto?.getRandomValues?.(t);`, () => `a.push(${v()});`, () => `s += t.subarray(1)[0];`, () => `s += t.buffer.byteLength;`, () => `t = new ${any(kinds)}Array(${3 + below(4)});`,
      () => `a = [${some(v, 5)}];`, () => `s += ${list()}.length;`, () => `s += t[t.length - 1];`, () => `b = a.slice();`,
    ])(); // prettier-ignore
  const kinds = ['Uint8', 'Int8', 'Uint8Clamped', 'Int16', 'Uint32', 'Float32', 'Float64'];
  const lines = Array.from({ length: 60 }, () => `try { ${line()} } catch { s++; }`);
  return `(function (u, crypto) { let s = 0; const k = Date.now() % 3, o = { k: 1, 0: 2 }; let a = [3, 1, 2, 10], b = ['b', 2, null], t = new Uint8Array(6);
    const f = new ${any(kinds)}Array([5, 3, 9, 1]), c = [];
    ${lines.join('\n    ')}
  })([4, 5, 6], globalThis.crypto);`;
}
// Lists and objects that the code spells out. Some are only read, others are written, compared, kept or handed on.
export function literalsOf(seed) {
  const next = randomFrom(seed);
  const below = (n) => next() % n;
  const any = (all) => all[below(all.length)];
  const v = () => any(['1', '2', `'ab'`, 'null', 'true', '-0', '1.5', 'undefined', '[7]', 'k', '300']);
  const list = () => `[${Array.from({ length: 1 + below(5) }, v).join(', ')}]`;
  const table = () => any([list, list, () => `{ x: ${v()}, y: ${v()}, 1: ${v()} }`, () => '[]', () => '{}'])();
  const key = () => any(['0', '1', '2', 'i % 3', 'c[p]', 'c[p++] % 4', `'1'`, `'x'`, `'length'`, `i & 1 ? 'x' : 'y'`]);
  const read = () => `s += String(${table()}[${key()}]);`;
  const line = () =>
    any([
      read, read, read, () => `t = ${table()}; s += t[${key()}];`, () => `t = ${table()}; try { t[${key()}] = ${v()}; } catch {} s += t[${key()}];`,
      () => `{ const own = ${table()}; for (let n = 0; n < 2; n++) s += own[${key()}]; }`, () => `kept = ${table()};`, () => `s += kept[${key()}];`,
      () => `s += peek(${table()}, ${key()});`, () => `if (${table()} === kept) s++;`, () => `o.f = ${table()}; s += o.f[${key()}];`,
      () => `t = ${table()}; if (i > 1) t[1] = i; s += t[1];`, () => `s += ${list()}.length;`, () => `[t, kept] = [kept, t];`, () => `s += typeof ${table()}[${key()}];`,
    ])(); // prettier-ignore
  const lines = Array.from({ length: 4 + below(6) }, line);
  return `(function (c) { let s = '', p = 0, t = [1, 2], kept = [3, 4]; const o = {}, k = c[1], peek = (from, at) => from[at];
    for (let i = 0; i < 5; i++) {
      ${lines.join('\n      ')}
    }
    return s; })(new Uint8Array([0, 2, 1, 3, 0, 1, 1, 2, 0, 3, 1, 0, 2, 2, 1, 0, 0, 1, 2, 3, 1, 1, 0, 2, 3, 1, 0, 0, 2, 1]));`;
}
// What an interpreter does before the first instruction of its program: objects of its own and some that came in,
// copies of them, values that stand in the code and others that an input decides. Then everything is read.
export function setupsOf(seed) {
  const next = randomFrom(seed);
  const below = (n) => next() % n;
  const any = (all) => all[below(all.length)];
  const names = ['a', 'b', 'd', 'e', 'given', 'this.k', 'this.o'];
  const one = () => any(names);
  const key = () => any(['0', '1', '2', `'1'`, `'x'`, `'y'`, `'length'`]);
  const v = () =>
    any([
      '1',
      '5',
      `'ab'`,
      'null',
      'x',
      'x + 1',
      'n',
      'n * 2',
      '3 * n',
      'Math.abs(n)',
      'here',
      'here - here',
      '-x',
      'given',
      one(),
    ]);
  const list = () =>
    `[${Array.from({ length: below(4) }, () => any(['1', '7', 'x', 'n', '[4, 5]', '{ x: 3 }', '...given', '...a'])).join(', ')}]`;
  const object = () =>
    any([
      '{ x: 0, y: 4 }',
      '{ x: [1, 2], y: { x: 5 } }',
      '{}',
      '{ x }',
      '{ x: n, 1: 2 }',
      'new Two(4)',
      'new Two(x)',
      '[1, [2, 3], 4]',
      '[8, 9]',
    ]);
  const made = () =>
    any([
      list, object, object, () => 'new Map()', () => 'new WeakMap()', () => 'new Map([[1, 2]])', () => 'new Array(3)', () => 'new Array()', () => `[...${one()}]`,
      () => `[...${one()}, 1]`, () => `${one()}.slice(${any(['', '', '1'])})`, () => `${one()}.concat(${any(['', '[1]'])})`, () => `Array.from(${one()})`, () => `own(${one()})`, () => `${one()}[${key()}]`,
      () => 'Object.assign({ x: 1 }, a)',
    ])(); // prettier-ignore
  const changed = (at) => `${at}[${any(['0', '1', `'0'`])}] = ${v()};`;
  const line = () =>
    any([
      () => `for (let i = 0; i < 2; i++) { n = ${any(['n * 2', 'n + x', 'n + i', 'i'])}; ${one()}[${any(['i', '0', `'x'`])}] = ${any(['n', 'i', 'n + 1', 'x'])}; }`,
      () => `a = [8, 9, [1, 2]]; ${changed('a')} b = ${any(['a.slice()', '[...a]', 'a.concat()', 'Array.from(a)', 'own(a)', '[...a, 1]', 'a.slice(1)'])}; ${any(['', changed('b')])}`,
      () => `${one()} = ${made()};`, () => `${one()} = ${made()};`, () => `${one()} = ${made()};`, () => `${one()}[${key()}] = ${v()};`, () => `${one()}[${key()}] = ${v()};`, () => `n = ${v()};`,
      () => `if (${any(['x > 1', 'x > 9', 'n > 1', 'here > 1', `${one()}[0] > 1`])}) ${one()}[${key()}] = ${any(['3', '4', 'x'])};`, () => `if (x > 1) { set(${one()}); }`,
      () => `Object.freeze(${one()});`, () => `JSON.stringify(${one()});`, () => `set(${one()}, ${v()});`, () => `${one()}.push(${v()});`, () => `n = ${one()}[${key()}];`, () => `${one()}.set?.(1, 2);`,
    ])(); // prettier-ignore
  const some = (most) => Array.from({ length: 1 + below(most) }, () => `try { ${line()} } catch {}`).join('\n    ');
  const start = any([
    'new VM(given, x).run(5)',
    'new VM(given, x).run()',
    'new VM([1, 2], 3).run(given)',
    'new VM(a, 2).run(a)',
    'new VM(given, a).run({ x: a })',
    'const vm = new VM(given, 1); vm.run(vm)',
    'const vm = new VM([1, 2], 1); vm.run([vm.k])',
    'const go = () => new VM(a, 1).run(); go()',
  ]);
  return `const [a, x] = [[5, 6, 7], 2]; const from = JSON.parse('{ "x": [1, 2, 3], "n": 2 }');
  class Two { constructor(x) { this.x = x; this.y = [x, 1]; } }
  const own = (list) => { const all = []; all[0] = list; all[1] = 2; return all; };
  const set = (o, v = 6) => { o[1] = v; o.x = 1; };
  class VM {
    constructor(given, x) {
    let n = 1, a = [1, 2], b = { x: 1 }, d = a, e = given; const here = Date.now() % 3; this.k = given; this.o = {};
    ${some(5)}
    this.all = [a, b, d, e];
    }
    run(given, x = from.n) {
    let n = 2, [a, b, d, e] = [[3], { x: [1, 2] }, null, this.k]; const here = Date.now() % 3;
    ${some(9)}
    const all = [a, b, d, e, given, this.k, this.o, this];
    let s = '';
    for (let i = 0; i < 3; i++) for (const o of all) {
      if (!o) continue;
      s += typeof o[0] + typeof o[1] + typeof o[2] + typeof o.x + typeof o.y + typeof o.length;
      for (const p of [o[0], o[1], o.x, o.y]) if (typeof p === 'object' && p) s += typeof p[0] + typeof p[1] + typeof p.x + typeof p.length;
    }
    return s;
    }
  }
  (function (given, x, a) { ${start}; })(from.x, from.n, [1, 2]);`;
}
// Registers that are closures, scopes in one another, and other functions that the program picks at the same place.
export function scopesOf(seed) {
  const next = randomFrom(seed);
  const below = (n) => next() % n;
  const any = (all) => all[below(all.length)];
  const [list, at] = [() => any(['R', 'R', 'D', 'own']), () => any(['c[p++] % 3', 'c[p++] % 3', '1', 'i % 2'])];
  const [v, method] = [
    () => any(['i', '3', 'x', 's']),
    () => any(['get', 'get', 'set', 'both', 'far', 'peek', 'late']),
  ];
  // Each of them has one place where nothing else is called.
  const alone = () => `s += Q[c[p++] & 1].${any(['late', 'calls', 'both', 'get'])}(${v()}) | 0;`;
  const line = () =>
    any([
      () => `s = ${list()}[${at()}].get() + 1 | 0;`,
      () => `${list()}[${at()}].set(${v()});`,
      () => `s += ${list()}[${at()}].${method()}(${v()}) | 0;`,
      () => `s += ${list()}[${at()}][${any(['names[c[p++] % 7]', `'get'`])}](${v()}) | 0;`,
      () => `F[c[p++] % F.length](${v()});`,
      () => `F.push(${any([`${list()}[1].get`, `${list()}[${at()}].set`, 'loose', '() => i', '(w) => { s = w; }'])});`,
      () => `${any(['R', 'own'])}[${at()}] = ${any(['reg', 'deep'])}(${v()});`,
      () => `own = [reg(${v()}), ${any(['reg', 'deep'])}(2), R[0]];`,
      () => `{ let held = ${v()}; const f = () => held++; s += f(); ${any(['kept = f;', '', 's += f();'])} }`,
      () => `s += kept();`,
      alone,
      () => `for (let k = 0; k < 2; k++) { F.push(() => k); s += F.at(-1)(); }`,
    ])();
  const only = below(3) ? line : alone;
  const lines = (n) => Array.from({ length: n }, only).join('\n        ');
  return `(function (c, x) {
    const names = ['get', 'set', 'both', 'far', 'peek', 'late', 'get'], page = Math;
    const reg = (v) => ({ get: () => v, set: (w) => (v = w), both: (w) => { const was = v; v = w; return was; },
      far: () => x + v, peek: () => page.abs(v), late: () => { let own = v; return (() => own + v)(); },
      calls: (n) => { loose(n); return v; } });
    function deep(v) { let far = v; return (function (w) { let v = w; return { get: () => v + far, set: (n) => { far = n; }, both: () => v++,
      far: () => { far++; return x; }, peek: () => far, late: (n) => reg(n).get() + far }; })(v); }
    const loose = (w) => { x = w; }, one = reg(4);
    const R = [reg(1), reg(2), ${any(['deep(3)', 'one', 'reg(3)'])}], D = [deep(1), deep(2), ${any(['deep(3)', 'one', 'R[1]'])}];
    let p = 0, s = 0, own = [R[0], reg(5), D[1]], kept = () => s; const Q = [reg(6), reg(7)], F = [R[0].get, ${any(['loose', 'R[1].get', 'D[0].get'])}];
    for (let i = 0; i < 6; i++) {
      switch (c[p++] % 3) {
        case 0: ${lines(4)} break;
        case 1: ${lines(4)} break;
        default: ${lines(4)}
      }
    }
    return s;
  })(new Uint8Array(400).map((_, n) => n * 7 % 11), 2);`;
}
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
      () => `long = '${'z'.repeat(any([198, 205]))}'; r[t] = x.map((one) => one + long.length);`,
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
  const text = `globalThis.here = 1; (function (given) { ${far} return (function (c) { ${start} ${run} return r; })(given); })(${given});`;
  // A function of another script, at the same place in it as one that calls it
  return text.replace('00000', String(Math.max(0, text.indexOf('/*here*/') - 30)).padEnd(5));
}
const NO_NAMES = new Set(['new', 'Set', 'flatMap', 'names', 'split']);
const [SEED, COUNT] = [Number(process.env.C1_SEED ?? 1), Number(process.env.C1_COUNT ?? 24)];
const RANDOM = Object.fromEntries(Array.from({ length: COUNT }, (_, n) => [`random ${SEED + n}`, programOf(SEED + n)]));
for (const [name, source] of Object.entries({ ADDRESSES, ALPHABET, ...RANDOM }))
  test(`the helpers say the same: ${name.toLowerCase()}`, { skip: noCore || noHook }, async () => {
    const [records] = await traceOf(source);
    const found = compared(records, WAYS['with the helpers of the lift']);
    assert.ok(found.isEqual, `${found.eye} in step ${found.step}\n${JSON.stringify(found.lines, null, 1)}`);
    assert.ok(found.core.events > 100 && !found.core.fault);
  });
for (let n = 0; n < COUNT; n++)
  test(`the helpers say the same of machine ${SEED + n}`, { skip: noCore || noHook }, async () => {
    const [records] = await traceOf(machineOf(SEED + n));
    const found = compared(records, WAYS['with the helpers of the lift']);
    assert.ok(found.isEqual, `${found.eye} in step ${found.step}\n${JSON.stringify(found.lines, null, 1)}`);
    assert.ok(found.core.events > 100 && !found.core.fault);
  });
for (let n = 0; n < Math.min(COUNT, 60); n++)
  test(`the helpers know the same changes of ${SEED + n}`, { skip: noCore || noHook }, async () => {
    const [records] = await traceOf(changesOf(SEED + n));
    for (const way of [
      WAYS['with the helpers of the lift'],
      FOR_PROGRAMS['as for a program, with the helpers of the lift'],
    ]) {
      const found = compared(records, way);
      assert.ok(found.isEqual, `${found.eye} in step ${found.step}\n${JSON.stringify(found.lines, null, 1)}`);
    }
  });
for (let n = 0; n < COUNT; n++)
  test(`the helpers know the same literals of ${SEED + n}`, { skip: noCore || noHook }, async () => {
    const [records] = await traceOf(literalsOf(SEED + n));
    const found = compared(records, WAYS['with the helpers of the lift']);
    assert.ok(found.isEqual, `${found.eye} in step ${found.step}\n${JSON.stringify(found.lines, null, 1)}`);
  });
for (let n = 0; n < 2 * COUNT; n++)
  test(`the helpers know the same before a run of ${SEED + n}`, { skip: noCore || noHook }, async () => {
    const [records] = await traceOf(setupsOf(SEED + n));
    const found = compared(records, WAYS['with the helpers of the lift']);
    assert.ok(found.isEqual, `${found.eye} in step ${found.step}\n${JSON.stringify(found.lines, null, 1)}`);
  });
for (let n = 0; n < Math.min(COUNT, 40); n++)
  test(`the helpers know the same views of ${SEED + n}`, { skip: noCore || noHook }, async () => {
    const [records] = await traceOf(viewsOf(SEED + n));
    const found = compared(records, FOR_PROGRAMS['as for a program, with the helpers of the lift']);
    assert.ok(found.isEqual, `${found.eye} in step ${found.step}\n${JSON.stringify(found.lines, null, 1)}`);
  });
test('Rust knows the functions of the language that V8 has', () => {
  const file = path.join(import.meta.dirname, '../core/src/formula/builtin.rs');
  const [, list] = /const LANGUAGE: &str = "([^"]*)"/.exec(fs.readFileSync(file, 'utf8'));
  const names = list.replaceAll('\\', ' ').split(/\s+/).filter(Boolean);
  assert.deepEqual(
    names.filter((name) => !isOfLanguage(name)),
    [],
  );
  for (const name of ['random', 'localeCompare', 'toLocaleString', 'fetch']) assert.ok(!names.includes(name), name);
  for (const one of [Math, JSON, Reflect, String.prototype, Array.prototype, Map.prototype])
    for (const name of Object.getOwnPropertyNames(one))
      if (isOfLanguage(name) && /^\w+$/.test(name)) assert.ok(names.includes(name), name);
});
test('Rust knows which functions leave what they get as it is', () => {
  const [ours, theirs] = ['../core/src/walk/unproven.rs', '../src/unproven-numbers.js'].map((name) => {
    const text = fs.readFileSync(path.join(import.meta.dirname, name), 'utf8');
    const [, names] = /const LEAVES\b[^=]*=([^;]*);/.exec(text);
    return [...names.matchAll(/\b[a-zA-Z]\w+\b/g)]
      .map(([name]) => name)
      .filter((name) => !NO_NAMES.has(name))
      .sort();
  });
  assert.deepEqual(ours, theirs);
  assert.ok(ours.length > 90);
});
for (let n = 0; n < COUNT; n++)
  test(`the helpers know the same scopes of ${SEED + n}`, { skip: noCore || noHook }, async () => {
    const [records] = await traceOf(scopesOf(SEED + n));
    const found = compared(records, FOR_PROGRAMS['as for a program, with the helpers of the lift']);
    assert.ok(found.isEqual, `${found.eye} in step ${found.step}\n${JSON.stringify(found.lines, null, 1)}`);
    assert.ok(found.core.events > 100 && !found.core.fault);
  });
for (let n = 0; n < COUNT; n++)
  test(`the helpers know the same functions of ${SEED + n}`, { skip: noCore || noHook }, async () => {
    const [records] = await traceOf(madeOf(SEED + n));
    const found = compared(records, FOR_PROGRAMS['as for a program, with the helpers of the lift']);
    assert.ok(found.isEqual, `${found.eye} in step ${found.step}\n${JSON.stringify(found.lines, null, 1)}`);
    assert.ok(found.core.events > 100 && !found.core.fault);
  });
