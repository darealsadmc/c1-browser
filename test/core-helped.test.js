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
// Random programs of what the helpers have a rule for: values that nobody knows before, in registers, lists,
// objects and
// variables of the page, functions of the language that change what they get or leave it, and functions in one another.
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
const NO_NAMES = new Set(['new', 'Set', 'flatMap', 'names', 'split']);
const [SEED, COUNT] = [Number(process.env.C1_SEED ?? 1), Number(process.env.C1_COUNT ?? 24)];
const RANDOM = Object.fromEntries(Array.from({ length: COUNT }, (_, n) => [`random ${SEED + n}`, programOf(SEED + n)]));
for (const [name, source] of Object.entries({ ADDRESSES, ...RANDOM }))
  test(`the helpers say the same: ${name.toLowerCase()}`, { skip: noCore || noHook }, async () => {
    const [records] = await traceOf(source);
    const found = compared(records, WAYS['with the helpers of the lift']);
    assert.ok(found.isEqual, `${found.eye} in step ${found.step}\n${JSON.stringify(found.lines, null, 1)}`);
    assert.ok(found.core.events > 100 && !found.core.fault);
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
