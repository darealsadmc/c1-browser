// Where core/src/taint says more than src/taint.js did: what was repaired after it was written in Rust. The tests that
// compare both know of it, see saysMore() in core-follow.js.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { skip as skipCore } from './built-core.js';
import { fromCore } from './core-follow.js';
import { skip as skipHook } from './hook.js';
import { shortly } from './short-sources.js';

const skip = skipCore || skipHook;
function cases(about, all) {
  for (const [code, want] of Object.entries(all))
    test(`${about}: ${code}`, { skip }, async () => assert.equal(await shortly(code, fromCore), want));
}

// With another reading it is the other object of the two that is written to, whatever way it goes to there.
const WAYS = [
  'one(l[i]);',
  '[l[i]].forEach((o) => one(o));',
  'for (const o of [l[i]]) one(o);',
  'for (const [, o] of [l[i]].entries()) one(o);',
  'for (const o of Object.values({ a: l[i] })) one(o);',
  'for (const o of new Set([l[i]])) one(o);',
  '((...all) => one(all[0]))(l[i]);',
  '((...all) => one(all[0]))(...[l[i]]);',
  'const [o] = [l[i]]; one(o);',
  'const { o } = { o: l[i] }; one(o);',
  'one([l[i]].slice()[0]);',
  'one([[l[i]]].flat()[0]);',
  'one(l.slice(i, i + 1)[0]);',
  'one([...[l[i]]].pop());',
  'one([l[i]].map((o) => o)[0]);',
  'one(new Map([[1, l[i]]]).get(1));',
  'const m = new Map(); m.set(1, l[i]); one(m.get(1));',
  'one(l.find((o, k) => k === i));',
  'function* g() { one(yield); } const all = g(); all.next(); all.next(l[i]);',
  'function* g() { yield l[i]; } one(g().next().value);',
  'await Promise.resolve(l[i]).then((o) => one(o));',
  'one(await l[i]);',
  'one((await Promise.all([l[i]]))[0]);',
];
cases(
  'an object that a reading chose',
  Object.fromEntries(
    WAYS.map((way) => [
      `(async () => { const i = r * 2 | 0, l = [{ v: 1 }, { v: 2 }], one = (o) => { o.v = 9; }; ${way} out(l[0].v); out(l[1].v); })();`,
      'r? | r?',
    ]),
  ),
);
cases('an object that no reading chose', {
  'const i = r * 0.5 | 0, l = [{ v: 1 }, { v: 2 }]; out(l[i].v); l[0].v = 9; out(l[0].v); out(l[1].v);': 'r* | - | -',
  'const i = r * 0.5 | 0, l = [{ v: 1 }, { v: 2 }], m = [l[i], { v: 3 }]; m[0].v = 9; out(l[1].v); out(m[1].v);':
    'r? | -',
});

cases('a list in which the chosen object lies as well', {
  // What was chosen is from `l` alone, whoever got the other list together with it.
  'const i = r * 2 | 0, x = { v: 1 }, z = { v: 5 }, m = [x, z], l = [x, { v: 2 }]; new Map([[1, l[i]], [2, m]]).get(1).v = 9; out(z.v); out(x.v);':
    '- | r?',
  'const i = r * 2 | 0, x = { v: 1 }, z = { v: 5 }, m = [x, z], l = [x, { v: 2 }]; ((...all) => all[0])(l[i], m).v = 9; out(z.v); out(x.v);':
    '- | r?',
});
cases('what a bound function of the script gives does not hang on the length of its list', {
  'const l = new Uint8Array(1 + r * 3 | 0); l.f = ((v) => v + 1).bind(null); out(l.f(q)); out(l.length);': 'q | r',
});
cases('a field that gets no new value', {
  'const o = { a: r, b: q }; Object.defineProperty(o, "a", { enumerable: false }); out(o.a); out(o.b);': 'r | q',
  'const o = { a: r }, how = {}; how.writable = false; Object.defineProperty(o, "a", how); out(o.a);': 'r',
  'const o = { a: r }; Object.defineProperties(o, { a: { enumerable: false } }); out(o.a); out(JSON.stringify(o));':
    'r | -',
  'const l = [r, 2]; Object.defineProperty(l, 0, { writable: false }); out(l[0]); out(l[1]);': 'r | -',
  'const o = { a: r }; Object.defineProperty(o, "a", { value: 1 }); out(o.a);': '-',
  'const o = { a: r }; Object.defineProperty(o, "a", { value: undefined }); out(o.a);': '-',
  'const o = { a: r }, how = { writable: false }; how.value = 7; Object.defineProperty(o, "a", how); out(o.a);': '-',
});

cases('NaN and Infinity are constants, as long as nobody reads another value there', {
  'out(r + NaN); out(NaN); out(-Infinity); out(new Uint8Array(NaN).length); out([1, 2].slice(0, Infinity)[1]);':
    'r | - | - | - | -',
});

cases('a part of a buffer is as long as that lets it', {
  'const b = new ArrayBuffer((r * 9 | 0) + 3); out(b.byteLength); out(b.slice(0).byteLength);': 'r | r*',
  'const b = new Uint8Array((r * 9 | 0) + 3); out(b.length); out(b.slice(1).length); out(b.slice()[0]);': 'r | r* | -',
  'const b = new ArrayBuffer(8); out(b.slice(0).byteLength); out(b.slice(r * 2).byteLength);': '- | r*',
});

cases('how far a walk through something got that a reading made', {
  'let k = 0; Array.from("" + q, (x, i) => { k = i; }); out(k);': 'q?',
  'let k = 0; Array.from("abc", (x, i) => { k = i; }); out(k);': '-',
  'let k = 0; [r, 1, 2].forEach((x, i) => { k = i; }); out(k);': '-',
  'let k = 0; [1, 2, 3].slice(0, r * 3 | 0).concat([4]).forEach((x, i) => { k = i; }); out(k);': 'r?',
});

cases('a BigInt is the number that it was made of', {
  'out(BigInt("5")); out(BigInt(q)); out(BigInt(q) + 1n);': '- | q | q',
  'out(BigInt.asUintN(8, BigInt(q))); out(BigInt.asIntN(8, 5n));': 'q | -',
});

cases('a list in front of what else is given', {
  'function f(a, b, c) { out(a); out(b); out(c); } f(...whole, 7); f(r, ...[q], 7);': 'r | q | - | r | q | -',
  'function f(a, ...b) { out(b[0]); out(b[1]); out(a); } f(...whole, q);': 'q | q | r',
  'class F { constructor(a, b) { this.a = a; this.b = b; } } const f = new F(...[r], 7); out(f.a); out(f.b);': 'r | -',
  'const o = { f(a, b) { return this.x + a; }, x: q }; out(o.f(...[r], 1));': 'q r',
  'out(String.fromCharCode(...[65 + r * 9], 66)); out(Math.max(...[r, 1], 0.5));': 'r | r',
  'const f = (a, b) => { out(a); out(b); }; f.call(null, ...[r], 5); f.apply(null, [r, 5]);': 'r | - | r | -',
});

cases('a list of which each entry is known', {
  'const m = []; m.push(...[r], 5); out(m[0]); out(m[1]); out(m.length);': 'r | - | -',
  'const m = []; m.push(...[5, r], 6); out(m[0]); out(m[1]); out(m[2]);': '- | r | -',
  'const m = []; m.push(...[r, 1]); out(m[0]); out(m[1]);': 'r | -',
  'const m = []; m.push.apply(m, [r, 5]); out(m[0]); out(m[1]);': 'r | -',
  'const m = []; m.push.call(...[m, 5, r]); out(m[0]); out(m[1]);': '- | r',
  'const m = [1]; m.unshift(...[r, 5]); out(m[0]); out(m[1]); out(m[2]);': 'r | - | -',
  'const m = [7]; m.splice(0, 0, ...[r, 5]); out(m[0]); out(m[1]); out(m[2]);': 'r | - | -',
  'const m = Array.of(...[r, 5]); out(m[0]); out(m[1]);': 'r | -',
  'const m = new Map(); m.set(...["k", r]); out(m.get("k")); out(m.size);': 'r | -',
  'const o = {}; Object.assign(...[o, { a: r }]); out(o.a);': 'r',
  'const o = {}; Object.defineProperty(...[o, "a", { value: r }]); out(o.a);': 'r',
  'const m = [].concat(...[[r], [q]]); out(m[0]); out(m[1]);': 'r | q',
  'const m = [].concat.apply([], [[r], [1]]); out(m[0]); out(m[1]); out(m.length);': 'r | - | -',
  'const c = new Uint8Array(4); c.fill(...[r * 99, 2]); out(c[3]); out(c[0]);': 'r | -',
  'out([3, r].at(...[1])); out([3, r].at(...[0])); out([3, r, q].slice(...[1, 2])[0]);': 'r | - | r',
});

cases('where replace() found something hangs on the text', {
  'let k; ("" + r).replace(".", (m, at) => { k = at; }); out(k);': 'r',
  'let k; ("" + r).replace(/(\\d)(\\.)/, (m, a, b, at) => { k = at; }); out(k);': 'r',
  'let k = ""; ("1" + q).replace(/1/g, (m, at) => { k += at; }); out(k);': 'q',
  'let k; ("a" + q + "a1").replace("a1", (m, at) => { k = at; }); out(k);': 'q',
  'let k; ("a" + q + "=").replace(/a(\\d+)(=)/, (m, a, b, at) => { k = at; }); out(k);': '-',
  'let k; ("ab" + q).replace("b", (m, at) => { k = at; }); out(k);': '-',
  'let k, f = (m, at) => { k = at; }; ("1" + q).replace(/\\d$/, f); "abcdefghijklmnopq.".replace(".", f); out(k);': '-',
  'let k; "a.b".replace(".", (m, at) => { k = at; }); out(k);': '-',
});
