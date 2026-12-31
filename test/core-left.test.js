// What the runs of a VM left behind, and how that is compared with a program, in Rust and in src/recorded-result.js.
// random-lifts.js says what can be set.
import { test } from 'node:test';
import { HELPERS, memoryAfter, recorded } from '../src/recorded-result.js';
import { Ref } from '../src/shadow.js';
import { skip as noCore } from './core.js';
import { skip } from './hook.js';
import { compareLifts, stackVm } from './random-lifts.js';
import { fresh, liftOf, valueOf } from './told-lifts.js';

const byNumber = ([a], [b]) => a - b;
const leftBy = (lifted, names) =>
  lifted.runs.map((run) => {
    const { cells, seen, gone, changed, since } = memoryAfter(lifted, run);
    const found = recorded(lifted, run, names);
    return [
      [...cells].map(([place, v]) => [place, valueOf(v, true), seen.has(place), gone.has(place)]),
      [...changed].sort((a, b) => a - b),
      [...since].map(([id, later]) => [id, later.size]).sort(byNumber),
      found && [found.checks, found.more, found.gaps, found.text, found.compared],
    ];
  });
// Every other object of the browser has a name in the program.
// An object of a kind that only the browser has, in the place of some of the results
const withOther = (lifted) => {
  const other = ({ id }) => new Ref(9_000_000 + id, 'other', lifted.steps.length % 2 ? 'HTMLDivElement' : '');
  const runs = lifted.runs.map((run) =>
    (run.gave?.id + lifted.steps.length) % 3 === 0 ? { ...run, gave: other(run.gave) } : run,
  );
  return { ...lifted, runs };
};
const namesOf = ({ globals }) => new Map([...globals.keys()].filter((_, n) => n % 2).map((id, n) => [id, `o${n + 1}`]));

// Programs that give back what the random ones do not
// They go round a loop first: what is over after a few instructions is not taken for a VM.
const LOOP = [1, 0, 2, 1, 3, 5, 2, 2, 1, 3, 11, 9];
const gives = (what) => stackVm(LOOP, { more: `case 11: S.push(${what}); break;` });
// The same in several instructions, each of which has the list or the object of the one before as `o`
const inTurn = (first, ...then) =>
  stackVm([...LOOP.slice(0, -2), 11, ...then.map((_, n) => 12 + n), 9], {
    more: [
      `case 11: S.push(${first}); break;`,
      ...then.map((what, n) => `case ${12 + n}: { const o = S.at(-1); ${what}; break; }`),
    ].join(' '),
  });
// It gives nothing back, and the script reads what lies in its memory then.
const leaves = (what, reads = 'M[0]') =>
  stackVm([...LOOP.slice(0, -1), 8, 0, 1, 7, 8, 1, 10], {
    calls: `((M) => (run(0, [6, 11]), ${reads}))(M)`,
    more: `case 11: S.push(${what}); break;`,
  });
const more = {
  'a number in its memory': leaves('S.pop()'),
  'a list in its memory': leaves('[S.pop(), "x"]'),
  'an object in its memory': leaves('({ a: S.pop(), b: [1] })'),
  'two places of its memory': leaves('[S.pop()]', '[M[0], M[1]]'),
  'an object that is empty': gives('(S.pop(), {})'),
  'a list that is empty': gives('(S.pop(), [])'),
  'an object with others in it': gives('((o) => ({ a: o, b: o, c: [o, { d: o }] }))({ x: S.pop() })'),
  'an object of a class': gives('new (class Own { constructor(v) { this.v = v; } })(S.pop())'),
  'a list with a hole that was read': gives('((l) => (l[1], l[5], l))([S.pop(), , 3])'),
  'a list that grew': gives('((l) => (l.push(S.pop()), (l[3] = 4), l))([1])'),
  'a list with a length of its own': gives('((l) => ((l.length = 4), (l[0] = S.pop()), l))([])'),
  'a list whose methods were read': gives('((l) => (l.map, l.push, l.toString, l))([S.pop()])'),
  'an object whose methods were read': gives('((o) => (o.toString, o.push, o))({ a: S.pop() })'),
  'an object with a method': gives('({ a: S.pop(), now: Date.now, push: [].push })'),
  'an object that got more': gives('Object.assign({ a: 1 }, { b: S.pop() })'),
  'an object that lost some': gives('((o) => (delete o.a, o))({ a: 1, b: S.pop() })'),
  'small bytes': gives('((l) => ((l[0] = S.pop()), l.length, l))(new Uint8ClampedArray(2))'),
  'large numbers': gives('((l) => ((l[0] = 1n), S.pop(), l))(new BigInt64Array(1))'),
  'entries behind a new end': gives('((l) => ((l[0] = S.pop()), (l[1] = 2), (l[2] = 3), (l.length = 1), l))([])'),
  'entries behind a new end that came back': gives(
    '((l) => ((l[1] = 2), (l[2] = 3), (l.length = 1), (l[2] = S.pop()), l))([1])',
  ),
  'a list read at its end': gives('((l) => ((l[0] = S.pop()), l.length, l[0], l[1], l[2], l))([])'),
  'a list read in a hole': gives('((l) => ((l[3] = S.pop()), l.length, l[1], l))([1])'),
  'a name that only the browser knows': gives('((o, k) => ((o[k] = S.pop()), o))({ a: 1 }, Symbol("own"))'),
  'a name of an object that is worked out': gives(
    '((o, k) => ((o[k] = S.pop()), o))({ a: 1 }, { toString: () => "b" })',
  ),
  'a method under another name': gives('((o) => ((o.push = [].pop), (o.at = S.pop()), o.push, o.at, o))([1])'),
  'a method of lists in an object': gives('((o) => ((o.toString = [].join), (o.map = [].map), o))({ a: S.pop() })'),
  'an entry that is undefined': gives('({ a: S.pop(), b: undefined, c: [undefined, 1] })'),
  'a promise and a set': gives('[S.pop(), Promise.resolve(1), new Set([1]), new WeakMap(), (() => {}).bind(null)]'),
  'arguments and an iterator': gives('[(function () { return arguments; })(S.pop(), 2), [1][Symbol.iterator]()]'),
  'an element of the global object': gives(
    '((globalThis.left = {}), (left.a = S.pop()), (globalThis.also = globalThis), undefined)',
  ),
  'an object only in the page': gives('((globalThis.left = { a: S.pop() }), undefined)'),
  'nothing at all': gives('(S.pop(), undefined)'),
  'made shorter later': inTurn('[S.pop()]', 'o[1] = 2; o[2] = 3', 'o.length = 1'),
  'made shorter, and longer again': inTurn('[S.pop()]', 'o[1] = 2; o[2] = 3', 'o.length = 1', 'o[3] = 4'),
  'made shorter, and one is back': inTurn('[S.pop()]', 'o[1] = 2; o[2] = 3', 'o.length = 0', 'o[1] = 5'),
  'emptied by pop': inTurn('[S.pop()]', 'o.push(7)', 'o.pop()', 'o.pop()'),
  'shifted, then read': inTurn('[S.pop(), 2, 3]', 'o.shift()', 'o[0]; o[1]', 'o[1] = 9'),
  'shifted, and its end is read': inTurn('[S.pop(), 2, 3]', 'o[0]; o[1]', 'o.shift()', 'o.length'),
  'sorted, then written': inTurn('[S.pop(), 2, 3]', 'o.sort()', 'o[0] = 1', 'o[5]'),
  'read behind its end': inTurn('[S.pop()]', 'o[4]; o[1]', 'o[2] = 1', 'o[3]'),
  'read in a hole': inTurn('[S.pop()]', 'o[3] = 1', 'o[1]; o[2]'),
  'an object that has a length': inTurn('({ 0: S.pop(), 1: 2, 2: 3 })', 'o[1] = 5', 'o.length = 1'),
  'bytes that are set': inTurn('new Uint8Array(4)', 'o[0] = S.at(-2) ?? 3', 'o.set([1, 2], 1)', 'o[3]; o.length'),
  'bytes that are all known': inTurn('new Uint8Array(2)', 'o[0] = 3; o[1] = 4', 'o.length'),
  'bytes from a buffer': inTurn('new Uint8Array(new ArrayBuffer(4))', 'o[2] = 3', 'o[0]; o[1]'),
  filled: inTurn('new Array(3)', 'o.fill(0)', 'o[1] = 4'),
  'assigned later': inTurn('({ a: S.pop() })', 'Object.assign(o, { b: 1 })', 'o.b; o.c', 'o.a = 2'),
  'taken away later': inTurn('({ a: S.pop(), b: 1 })', 'delete o.b', 'o.b', 'o.c = undefined'),
  'large whole numbers': gives('[BigInt(S.pop()) ** 30n, -5n, 0n]'),
  'a large whole number': gives('-(BigInt(S.pop()) ** 60n)'),
  'a large whole number in its memory': leaves('BigInt(S.pop())'),
  'a date': gives('[S.pop(), new Date(0), /a/g, new Error("x")]'),

  'a list in a list': gives('[S.pop(), [1, , "x"], [[]]]'),
  'an object': gives('({ a: S.pop(), "b c": { d: null }, 7: -0 })'),
  'a list that holds itself': gives('((l) => (l.push(l, 2), l))([S.pop()])'),
  'a list with a name': gives('Object.assign([S.pop(), 2], { name: 1 })'),
  'a list that became shorter': gives(
    '((l) => (l.pop(), l.shift(), l.push(5), (l.length = 1), l))([1, 2, S.pop(), 4])',
  ),
  'a list that was sorted': gives('[3, S.pop(), 1].sort()'),
  bytes: gives('new Uint8Array([1, S.pop(), 3])'),
  numbers: gives('((l) => ((l[1] = S.pop()), l))(new Float64Array(3))'),
  'a function': gives('[S.pop(), (n) => n, parseInt]'),
  'a Map': gives('new Map([[1, S.pop()]])'),
  'an object of the language': gives('[Math, JSON, S.pop()]'),
  'a long text': gives('String(S.pop()).repeat(40_000)'),
  'a text with a break': gives('S.pop() + "\\n\\u2028\\ud800\\""'),
  'a symbol': gives('[Symbol.iterator, S.pop()]'),
  'a name of the page': gives('((globalThis.left = [S.pop()]), undefined)'),
  'a name of the page and a result': gives('((globalThis["a b"] = S.pop()), 5)'),
};

test('what a run left and gave is told the same in Rust', { skip: skip || noCore }, (t) =>
  compareLifts(
    t,
    'left',
    (lifted) => liftOf(fresh(withOther(lifted)), { called: [...namesOf(lifted)] }, { hasBig: true }),
    (lifted) => [HELPERS, ...leftBy(withOther(lifted), namesOf(lifted))],
    { more: Object.entries(more) },
  ),
);
