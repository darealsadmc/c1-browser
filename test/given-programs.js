// VMs whose programs are given what the random ones are not: bytes, long texts, maps, functions and objects.
import { stackVm } from './vm-scripts.js';

// A loop first: what is over after a few instructions is not taken for a VM. Then `what` works with `g`, which came in
// as `given`.
const LOOP = [1, 0, 2, 1, 3, 5, 2, 2, 1, 3, 11, 9];
const takes = (given, what) =>
  stackVm(LOOP, {
    calls: `run(0, [6, 11, ${given}])`,
    more: `case 11: { const g = a[2], x = S.pop(); S.push(${what}); break; }`,
  });
export const GIVEN = {
  bytes: takes('new Uint8Array([1, 2, 3])', 'g[0] + g[2] + x'),
  'bytes with their length': takes('new Uint8Array(5)', 'g[1] + g.length + x'),
  'no bytes at all': takes('new Uint8Array(0)', 'g.length + x'),
  'large numbers of one size': takes('new Float64Array([0.5, -0, NaN])', 'g[0] + g[1] + g[2] + x'),
  'BigInts of one size': takes('new BigInt64Array([5n, -6n])', '`${g[0]}${g[1]}` + x'),
  'very many bytes': takes('new Uint8Array(20_000_000)', 'g[3] + g.length + x'),
  'as many as are allowed': takes('new Uint8Array(1 << 24)', 'g[3] + g.length + x'),
  'bytes twice': takes('((l) => [l, l])(new Uint16Array([7, 8]))', 'g[0][1] + g[1][0] + x'),
  'a long text': takes('"abc".repeat(30_000)', 'g.length + g.charCodeAt(5) + x'),
  'a long text in a list': takes('["abc".repeat(30_000)]', 'g[0].length + x'),
  'a text with a break': takes('"a\\n\\"\\u2028\\ud800"', 'g.length + g + x'),
  'zero below zero': takes('-0', '1 / g + x'),
  'zero below zero in a list': takes('[-0, null, undefined, true]', '1 / g[0] + `${g[1]}${g[2]}${g[3]}` + x'),
  'a map': takes('new Map([[1, 2]])', 'g.get(1) + x'),
  'a set in an object': takes('({ s: new Set([1]), w: new WeakMap() })', '`${g.s.has(1)}${g.w.has(g)}` + x'),
  'a map that is seen twice': takes('((m) => [m, m])(new Map([[1, 2]]))', 'g[0].get(1) + g[1].size + x'),
  'a function': takes('(n) => n + 1', 'g(x)'),
  'a function in an object': takes('({ f(n) { return n + 1; }, g: Math.abs, h: Math })', 'g.f(x) + g.g(-1) + g.h.PI'),
  'a function that is only asked about': takes('[() => 1]', 'typeof g[0] + x'),
  'a list and its methods': takes('[3, 4]', '(g.push, g.map, g.toString, g.length) + g[1] + x'),
  'an object with methods of its own': takes(
    '({ push: [].push, toString: [].join, at: 1, length: 9 })',
    '`${typeof g.push}${typeof g.toString}${g.at}${g.length}` + x',
  ),
  'a list with another method': takes(
    'Object.assign([1], { at: Math.abs, own: 2, 7: 3 })',
    'g.at(-2) + g.own + g[7] + x',
  ),
  'a list with values for methods': takes('Object.assign([1], { map: 5, at: (n) => n })', 'g.map + g.at(2) + x'),
  'a read behind the end': takes('[1, 2]', '`${g[2]}${g[9]}${g[0]}` + x'),
  'a read in a hole': takes('[1, , , 4]', '`${g[1]}${g[3]}` + x'),
  'a read of an empty list': takes('[]', '`${g[0]}` + x'),
  'names with other letters': takes('({ "a b": 1, "ä\\"": { __proto__: null, y: 2 } })', 'g["a b"] + g["ä\\""].y + x'),
  'an object that holds itself': takes('((o) => ((o.o = o), (o.l = [o]), (o.v = 2), o))({})', 'g.o.l[0].v + x'),
  'objects of the browser': takes(
    '[globalThis, JSON, Symbol.iterator, new Date(5), /a/g]',
    'g[3].getTime() + `${typeof g[2]}${g[4].source}${typeof g[0]}${typeof g[1]}` + x',
  ),
  arguments: takes('(function () { return arguments; })(4, 5)', 'g[1] + g.length + x'),
  'a view of a buffer': takes('new DataView(new ArrayBuffer(8))', 'g.getUint8(1) + g.byteLength + x'),
  'names of an object': takes('({ a: 1, b: 2 })', 'Object.keys(g).join() + x'),
};
// Right only in Rust. core/src/verdict/peel.rs writes `77` for `77n`, and `o[007]`, which is `o[7]`, for the name
// "007".
export const ONLY_IN_RUST = {
  'a BigInt': takes('77n', '`${g * 2n}` + x'),
  'a name that is a number': takes(
    '({ 7: 1, "007": 2, "-1": 3, "1.5": 4, "": 5, 4294967295: 6 })',
    'g[7] + g["007"] + g[-1] + g[1.5] + g[""] + g[4294967295] + x',
  ),
};
