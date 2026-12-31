// A source belongs to the entry it was written to, and not to the list, Map or object around it. Readings are fractions
// here and constants are whole numbers, so every value shows by itself what it is.
import assert from 'node:assert/strict';
import test from 'node:test';
import { follow } from '../src/taint.js';
import { run, skip } from './hook.js';

const isReading = (text) => /^0\.|e-/.test(text);

// What each Symbol.for() was given, that held anything but constants: [text, 'source:kind ...'].
async function handedOut(code) {
  const { recording } = await run(code, true, undefined, ['--steps']);
  assert.deepEqual(recording.problems, []);
  const { handed, odd } = follow(recording.records);
  assert.equal(odd, 0);
  return handed
    .filter(({ to }) => /\bfor$/.test(to))
    .map(({ pieces }) => {
      const from = pieces.flatMap((p) => [...p.from].map(([name, how]) => `${name}:${how}`));
      return [pieces.map((p) => p.text).join(''), [...new Set(from)].sort().join(' ')];
    });
}

const R = 'Math.random()';
// Each gives a list: the constants in it must have no source, and the readings theirs for certain.
const EXACT = {
  push: `const a = [560, 5]; a.push(${R}); [a.at(0), a[1], a.at(-1), a.length]`,
  pop: `const a = [560]; a.push(${R}); [a.pop(), a.pop(), a.length]`,
  unshift: `const a = [560]; a.unshift(${R}); [a[1], a[0]]`,
  shift: `const a = [560, ${R}, 7]; [a.shift(), a[0], a[1]]`,
  'pop after shift': `const a = [560, ${R}]; a.unshift(7); a.shift(); a.shift(); [a.pop(), a.length]`,
  splice: `const a = [1, ${R}, 3, 4]; const b = a.splice(1, 2, 8, ${R}, 9); [b[0], b[1], ...a]`,
  slice: `const a = [1, ${R}, 3].slice(-2); [a[0], a[1]]`,
  concat: `const a = [1].concat([2, ${R}], 4); [...a]`,
  reverse: `const a = [1, 2, ${R}]; a.reverse(); [a[0], a[1], a[2]]`,
  spread: `const a = [1, ...[2, ${R}], 3]; [a[0], a[1], a[2], a[3]]`,
  'spread of arguments': `const f = (...r) => [r[1], r[0]]; f(...[560, ${R}])`,
  'spread after an argument': `const f = (a, b, c) => [a, b, c]; f(1, ...[560, ${R}])`,
  'taken apart': `const [a, , b] = [1, 2, ${R}]; [a, b]`,
  'under text keys': `const a = [1, 2, 3]; for (const k in a) a[k] = ${R}; a[1] = 560; [...a]`,
  'under a text key, then moved': `const a = [1, 2, 3], k = String(a.length - 2); a[k] = ${R}; [a.slice(1)[0], a[1], a[0]]`,
  'under a text key, then joined': `const a = [1, 2, 3], k = String(a.length - 2); a[k] = ${R}; [...a.concat(4)]`,
  'under a text key, then turned round': `const a = [1, 2, 3], k = String(a.length - 3); a[k] = ${R}; a.reverse(); [...a]`,
  'an object under text keys': `const o = {}; for (const k of ['0', '1']) o[k] = ${R}; o[1] = 560; [o[0], o['1']]`,
  'an object under a number, by its text': `const o = {}, k = '2'; o[2] = ${R}; const { [k]: y } = o; [y]`,
  'numbers under text keys': `const u = new Float64Array(2); for (const k in u) u[k] = ${R}; u[0] = 560; [u[0], u[1]]`,
  'a Map has both keys': `const m = new Map(); m.set('1', ${R}); m.set(1, 560); [m.get(1), m.get('1')]`,
  iterated: `const out = []; for (const x of [1, ${R}, 3]) out.push(x); out`,
  'given to a callback': `const out = []; [1, ${R}, 3].forEach((x, i) => out.push(x, i)); out`,
  map: `[1, ${R}, 3].map((x) => x)`,
  filter: `[0, ${R}, 3].filter((x) => x)`,
  Map: `const m = new Map([['z', 1]]); m.set('a', 560); m.set('b', ${R}); [m.get('a'), m.get('b'), m.get('z'), m.size]`,
  'object spread': `const o = { ...{ a: 1, b: ${R} } }; [o.a, o.b]`,
  'object assign': `const o = Object.assign({ c: 2 }, { a: 1, b: ${R} }); [o.a, o.b, o.c]`,
  'defined property': `const o = { a: 1 }; Object.defineProperty(o, 'b', { value: ${R} }); [o.a, o.b]`,
  'function of the language': `${R}; [Math.abs(560), Math.floor(5.5), Math.max(5, 7), Math.PI > 3 ? 1 : 0]`,
  'text split': `const a = ('7 ' + ${R} + ' 9').split(' '); [a[0], a[1], a[2]]`,
  'list joined and split': `const l = [1, 2]; l.push(${R}); const a = l.join(' ').split(' '); [a[0], a[2]]`,
};
for (const [name, code] of Object.entries(EXACT)) {
  test(`which entry holds the reading: ${name}`, { skip }, async () => {
    // The last expression of the code is the list.
    const at = code.lastIndexOf('; ') + 1;
    const all = await handedOut(`${code.slice(0, at)} for (const x of ${code.slice(at)}) Symbol.for(String(x));`);
    for (const [text, from] of all) assert.deepEqual([text, from], [text, isReading(text) ? 'Math.random:value' : '']);
    const { result } = await run(`${code.slice(0, at)} [${code.slice(at)}].flat().map(String).join('|')`, false);
    assert.equal(all.length, result.split('|').filter(isReading).length);
  });
}

// Where the trace does not tell which entry it is, nothing is said for certain.
const UNSURE = {
  sort: `const a = [3, 5]; a.push(${R}); a.sort(); Symbol.for(a[2]);`,
  'parsed JSON': `const o = JSON.parse('{"a":1,"b":' + ${R} + '}'); Symbol.for(o.a);`,
  'given to a function without a rule': 'const o = { a: 1 }; Symbol.for(o); o.b = 2; Symbol.for(o.a);',
};
for (const [name, code] of Object.entries(UNSURE)) {
  test(`one entry may hold it: ${name}`, { skip }, async () => {
    const [, from] = (await handedOut(code)).at(-1);
    assert.match(from, /:maybe/);
    assert.doesNotMatch(from, /:value/);
  });
}

test('all of a list has all that is in it, for certain', { skip }, async () => {
  const [[, from]] = await handedOut(`const a = [3, 5]; a.push(${R}); a.sort(); Symbol.for(a.join());`);
  assert.equal(from, 'Math.random:value');
});

// --- Random programs ---

// What a built-in gives to a function that it runs. [program, sources of what is handed out]; q has a reading in it.
const [SURELY, MAYBE] = ['Math.random:value', 'Math.random:maybe'];
const GIVEN = {
  'a Map taken apart': ['Array.from(new Map([["k", q], ["j", 5]]), ([k, v]) => k + v).join()', MAYBE],
  'a Map as pairs': ['Array.from(new Map([["k", q], ["j", 5]]), (e) => e[1]).join()', MAYBE],
  'a Map spread': ['[...new Map([["k", q]])].map(([k, v]) => k + v).join()', MAYBE],
  'forEach of a Map': ['let s = ""; new Map([["k", q]]).forEach((v, k) => { s += k + v; }); s', MAYBE],
  'forEach of a Set': ['let s = ""; new Set([q]).forEach((v) => { s += v; }); s', MAYBE],
  'a Map of constants': ['Array.from(new Map([["k", 4], ["j", 5]]), ([k, v], n) => k + v + n).join()'],
  'a place': ['Array.from({ length: 3 }, (_, n) => n + q.length * 0).join()', SURELY],
  'only a place': ['q; Array.from({ length: 3 }, (_, n) => n).join()'],
  'an object like a list': ['Array.from({ length: 2, 0: "a", 1: q }, (x) => x).join()', MAYBE],
  letters: ['Array.from("x" + q, (c) => c).slice(3).join("")', SURELY],
  'letters without a reading': ['Array.from("ab" + q, (c) => c)[1]'],
  'letters of two units': ['Array.from("\u{1f600}a" + q, (c) => c)[1]'],
  'codes of letters': ['Uint8Array.from("x" + q, (c) => c.charCodeAt(0))[4]', SURELY],
  'a code without a reading': ['Uint8Array.from("x" + q, (c) => c.charCodeAt(0))[0]'],
  'reduce with a start': ['[3, 1].reduce((a, x, n) => a + x + n, q)', SURELY],
  'reduce without a start': ['["a", q, "b"].reduce((a, x) => a + x)', SURELY],
  'reduce of constants': ['q; [3, 1].reduce((a, x, n) => a + x + n, 0)'],
  reduceRight: ['[3, 1].reduceRight((a, x, n) => a + x + n, q)', MAYBE],
  sort: ['let s = ""; [q, "b"].sort((a, b) => { s += a; return 0; }); s', MAYBE],
  'sort of constants': ['q; [3, 1, 2].sort((a, b) => a - b).join()'],
  // Functions that run a callback leave out the holes of a list
  'holes behind the end': ['const l = [1, 2]; l[4] = q; let s = ""; l.forEach((x) => { s += x; }); s', MAYBE],
  'holes in a literal': ['let s = ""; [1, , q].map((x) => { s += x; }); s', MAYBE],
  'holes in a new list': ['const l = new Array(5); l[3] = q; let s = ""; l.some((x) => { s += x; }); s', MAYBE],
  'holes for reduce': ['const l = [1, 2]; l[4] = q; l.reduce((a, x) => a + x, "")', MAYBE],
  'holes for reduce without a start': ['[, q, , "b"].reduce((a, x) => a + x)', MAYBE],
  'holes for filter': ['[1, , q].filter((x) => x !== 1)[0]', MAYBE],
  'holes and objects': [
    'const l = [{ a: 1 }]; l[2] = { a: q }; let s = ""; l.forEach((x) => { s += x.a; }); s',
    SURELY,
  ],
  'holes and constants': ['q; const l = [1, 2]; l[4] = 3; let s = ""; l.forEach((x) => { s += x; }); s'],
  'a list without holes': ['let s = ""; [1, q, 3].forEach((x) => { s = x; }); s'],
  'a generator': ['Array.from((function* () { yield q; })(), (x) => x).join()', SURELY],
  'objects from JSON': ['JSON.parse(JSON.stringify([{ a: q }])).map((x) => x.a).join()', MAYBE],
};
for (const [name, [code, want]] of Object.entries(GIVEN))
  test(`a function that a built-in runs is given: ${name}`, { skip }, async () => {
    const from = await handedOut(`const q = 'q-' + ${R}; Symbol.for(String(eval(${JSON.stringify(code)})));`);
    assert.deepEqual(new Set(from.map(([, one]) => one)), new Set(want ? [want] : []));
  });

// What stands in a list after a write is there because of what chose the place. r is 0 or 1.
const PLACED = {
  // [program, sources of what is handed out]
  'read before': ['const l = [1, 2]; l[0]; l[1]; l[r]', 'choice'],
  'read before in a loop': ['const l = [1, 2]; for (let n = 0; n < 2; n++) l[n]; l[r % 2]', 'choice'],
  'a name read before': ['const o = { a: 5, b: 6 }; o.a + o.b; o["ab"[r]]', 'choice'],
  'bytes read before': ['const l = new Uint8Array([5, 6]); l[0] + l[1]; l[r]', 'choice'],
  'a Map read before': ['const l = new Map([[0, 5], [1, 6]]); l.get(0) + l.get(1); l.get(r)', 'choice'],
  'letters read before': ['const l = "xy"; l[0] + l[1]; l[r]', 'choice'],
  'read twice by numbers': ['const l = [1, 2]; let n = 1; l[0]; l[n - 1]'],
  written: ['const l = [1, 2]; l[r] = 9; l[r]', 'choice'],
  'one entry': ['const l = [1, 2]; l[r] = 9; l[0]', 'choice'],
  'the other entry': ['const l = [1, 2]; l[r] = 9; l[1]', 'choice'],
  join: ['const l = [1, 2]; l[r] = 9; l.join()', 'choice'],
  codes: ['const l = [65, 66]; l[r] = 67; String.fromCharCode(...l)', 'choice'],
  iterated: ['const l = [1, 2]; l[r] = 9; let s = ""; for (const x of l) s += x; s', 'choice'],
  copied: ['const l = [1, 2]; l[r] = 9; [...l][0]', 'choice'],
  reversed: ['const l = [1, 2]; l[r] = 9; l.reverse(); l[1]', 'choice'],
  'an entry of its own': ['const l = [1, 2], o = [5]; l[r] = l[1 - r]; l[0] + o[0]', 'choice'],
  'an object as a table': ['const l = { 0: 1, 1: 2 }; l[r] = 9; l[0]', 'choice'],
  splice: ['const l = [1, 2, 3]; l.splice(r, 1, 9); l.join()', 'choice'],
  'cut off by splice': ['[1, 2, 3].splice(r, 1)[0]', 'choice'],
  slice: ['[1, 2, 3].slice(r)[0]', 'choice'],
  bytes: ['const l = new Uint8Array(2); l[r] = 9; l[0]', 'choice'],
  'bytes joined': ['const l = new Uint8Array(2); l[r] = 9; l.join()', 'choice'],
  'bytes copied': ['const l = new Uint8Array(2); l[r] = 9; new Uint8Array(l)[1]', 'choice'],
  'bytes sliced': ['const l = new Uint8Array(2); l[r] = 9; l.slice()[1]', 'choice'],
  'as a larger number': ['const l = new Uint8Array(2); l[r] = 9; new Uint16Array(l.buffer)[0]', 'choice'],
  'bytes: fill': ['const l = new Uint8Array(3); l.fill(9, r); l.join()', 'choice'],
  'bytes: set': ['const l = new Uint8Array(3); l.set([9], r); l.join()', 'choice'],
  'bytes: copyWithin': ['const l = new Uint8Array([1, 2, 3]); l.copyWithin(r, 1); l.join()', 'choice'],
  'bytes: slice': ['new Uint8Array([1, 2, 3]).slice(r)[0]', 'choice'],
  DataView: ['const l = new Uint8Array(3); new DataView(l.buffer).setUint8(r, 9); l.join()', 'choice'],
  subarray: ['new Uint8Array([1, 2, 3]).subarray(r)[0]', 'choice'],
  'written to a subarray': ['const l = new Uint8Array(3); l.subarray(r)[0] = 9; l.join()', 'choice'],
  'a window': ['new Uint8Array(new Uint8Array([1, 2, 3]).buffer, r)[0]', 'choice'],
  // What is there whatever was chosen
  'written later': ['const l = [1, 2]; l[r] = 9; l[0] = 5; l[0]'],
  'bytes written later': ['const l = new Uint8Array(2); l[r] = 9; l[0] = 5; l[0]'],
  'another list': ['const l = [1, 2], o = [5]; l[r] = 9; o[0]'],
  'only a window': ['const l = new Uint8Array([1, 2]); l.subarray(r); l.join()'],
  'a place without a reading': ['const l = [1, 2], n = [1]; l[n[0]] = 9; l.join()'],
  'another field': ['const l = { a: 1 }; l["x" + r] = 9; l.a'],
};
// An object that a reading chose: r is 0 or 1, and with the other one all that is in it would be something else.
const OBJECTS = 'const O = [{ a: 1, l: [5] }, { a: 2, l: [6] }], L = [[1, 9], [2, 9]];';
const CHOSEN = {
  // [program, sources of what is handed out]
  'a field': ['O[r].a', 'choice'],
  'a field read before': ['O[0].a; O[1].a; O[r].a', 'choice'],
  'a field of a field': ['O[r].l[0]', 'choice'],
  'an entry': ['L[r][0]', 'choice'],
  'a text that was written': ['const x = [{ t: String(1) }, { t: String(2) }]; x[r].t', 'choice'],
  'bytes in a list': ['[new Uint8Array([1]), new Uint8Array([2])][r][0]', 'choice'],
  'out of a Map': ['[new Map([["k", 1]]), new Map([["k", 2]])][r].get("k")', 'choice'],
  'by at()': ['O.at(r).a', 'choice'],
  'by find()': ['O.find((x, n) => n === r).a', 'choice'],
  'given to a function': ['((x) => x.a)(O[r])', 'choice'],
  'given with others': ['((...x) => x[0].a)(O[r])', 'choice'],
  'kept in an object': ['const h = { v: O[r] }; h.v.a', 'choice'],
  JSON: ['JSON.stringify(L[r])', 'choice'],
  join: ['L[r].join()', 'choice'],
  loop: ['let s = ""; for (const x of L[r]) s += x; s', 'choice'],
  callback: ['let s = ""; L[r].forEach((x) => { s += x; }); s', 'choice'],
  'taken apart': ['const [x] = L[r]; x', 'choice'],
  'fields taken apart': ['const { a } = O[r]; a', 'choice'],
  copy: ['({ ...O[r] }).a', 'maybe'],
  'copy of a list': ['[...L[r]][0]', 'maybe'],
  slice: ['L[r].slice()[0]', 'maybe'],
  map: ['L[r].map((x) => x)[0]', 'maybe'],
  assign: ['Object.assign({}, O[r]).a', 'maybe'],
  names: ['Object.keys([{ a: 1 }, { b: 1 }][r])[0]', 'maybe'],
  'in a Map': ['new Map([["k", O[r]]]).get("k").a', 'maybe'],
  'a function': ['[() => 1, () => 2][r]()', 'choice'],
  'a function by its name': ['({ f: () => 1, g: () => 2 })["fg"[r]]()', 'choice'],
  'a method': ['[{ f: () => 1 }, { f: () => 2 }][r].f()', 'choice'],
  'a function with call()': ['[() => 1, () => 2][r].call(null)', 'choice'],
  'a built-in function': ['[Math.floor, Math.ceil][r](1.5)', 'choice'],
  // What was read in a chosen place before is not chosen by that when it is read in a fixed one.
  'the first one after that': ['O[r].a; O[0].a'],
  'its field after that': ['O[r].a; O[r].l; O[0].l[0]'],
  'an entry after that': ['const l = [1, 2]; l[r]; l[0] + l[1]'],
  'a text after that': ['const l = ["ab", "cd"]; l[r]; l[0]'],
  'bytes after that': ['const l = new Uint8Array([5, 6]); l[r]; l[0]'],
  'both of them': ['L[r]; L[0][0] + L[1][0]'],
};
for (const [name, [code, how]] of Object.entries(CHOSEN))
  test(`an object that a reading chose: ${name}`, { skip }, async () => {
    const from = await handedOut(
      `const r = (${R} * 2) | 0; ${OBJECTS} Symbol.for(String(eval(${JSON.stringify(code)})));`,
    );
    assert.deepEqual(new Set(from.map(([, one]) => one)), new Set(how ? [`Math.random:${how}`] : []));
  });
// What stands where a reading could have written: nothing, or a number made of two bytes. p is 0 and made of a reading.
const OVER = {
  // [program, sources of what is handed out]
  'nothing was written': ['const v = [1, 7]; v[p] = undefined; v[0] | 0', 'Date.now:choice'],
  'nothing was there': ['const v = [1, 7, undefined]; v[p] = 4; typeof v[2]', 'Date.now:choice'],
  'nothing behind the end': ['const v = [1, 7]; v[p] = 4; typeof v[5]', 'Date.now:choice'],
  'nothing under a name': ['const v = { a: 1 }; v["b" + p] = 4; typeof v.b1', 'Date.now:maybe'],
  'nothing, and no reading': ['const v = [1, undefined]; v[0] = 4; typeof v[1]'],
  'nothing under another name': ['const v = { a: 1 }; v["b" + p] = 4; typeof v.c'],
  'two bytes, taken off': [
    'const v = [...new Uint16Array(new Uint8Array([a, 1, 5, 2]).buffer)]; v[p + 1] = 4; v.shift()',
    'Math.random:value,Date.now:choice',
  ],
  'two bytes, read': [
    'const v = [...new Uint16Array(new Uint8Array([a, 1, 5, 2]).buffer)]; v[p + 1] = 4; v[0]',
    'Math.random:value,Date.now:choice',
  ],
};
for (const [name, [code, how]] of Object.entries(OVER))
  test(`a place that could have been written: ${name}`, { skip }, async () => {
    const from = await handedOut(
      `const q = Date.now(), p = q - q, a = 3 + ((${R} * 200) | 0); Symbol.for(String(eval(${JSON.stringify(code)})));`,
    );
    assert.deepEqual(new Set(from.flatMap(([, one]) => one.split(' '))), new Set(how?.split(',') ?? []));
  });
// every() and some() stop at the first no or yes, so each answer before the last one had a part in it.
const ASKED = {
  // [program, sources of what is handed out]
  every: ['[r, 1].every((x) => x === 1 || x === 0)', 'choice'],
  'every, asked for the last': ['[r, 1].map((x) => x + 1).every((x) => x > 0)', 'choice'],
  some: ['[r, 0].some((x) => x === 2)', 'choice'],
  'some of bytes': ['new Uint8Array([r, 0]).some((x) => x === 2)', 'choice'],
  'three entries': ['[1, r, 2, 0].some((x) => x === 3)', 'choice'],
  'of constants': ['[1, 0].some((x) => x === 2)'],
  'behind the one that stopped it': ['[2, r].some((x) => x === 2)'],
  'reduce, which never stops': ['[r, 5].reduce((a, b) => b)'],
};
for (const [name, [code, how]] of Object.entries(ASKED))
  test(`each answer has a part: ${name}`, { skip }, async () => {
    const from = await handedOut(`const r = (${R} * 2) | 0; Symbol.for(String(eval(${JSON.stringify(code)})));`);
    assert.deepEqual(new Set(from.map(([, one]) => one)), new Set(how ? [`Math.random:${how}`] : []));
  });
// Written to an object, or under a name, that a reading chose: with the other one it would stand somewhere else.
const WROTE = {
  // [program, sources of what is handed out]
  'a field of the first': ['O[r].a = 9; O[0].a', 'maybe'],
  'a field of the second': ['O[r].a = 9; O[1].a', 'maybe'],
  'a field read before': ['O[0].a; O[1].a; O[r].a = 9; O[0].a', 'maybe'],
  'an object kept elsewhere': ['const x = O[0]; O[r].a = 9; x.a', 'maybe'],
  'through a variable': ['const x = O[r]; x.a = 9; O[0].a', 'maybe'],
  'through a function': ['((x) => { x.a = 9; })(O[r]); O[0].a', 'maybe'],
  'through at()': ['O.at(r).a = 9; O[0].a', 'maybe'],
  'an entry': ['L[r][0] = 8; L[0][0]', 'maybe'],
  'an entry of a field': ['O[r].l[0] = 9; O[0].l[0]', 'maybe'],
  'with push()': ['L[r].push(8); L[0].join()', 'maybe'],
  'with reverse()': ['L[r].reverse(); L[0][0]', 'maybe'],
  'with sort()': ['L[r].sort((a, b) => b - a); L[0][0]', 'maybe'],
  'with Object.assign()': ['Object.assign(O[r], { a: 9 }); O[0].a', 'maybe'],
  'a byte': ['const b = [new Uint8Array(1), new Uint8Array(1)]; b[r][0] = 9; b[0][0]', 'maybe'],
  'bytes with fill()': ['const b = [new Uint8Array(1), new Uint8Array(1)]; b[r].fill(9); b[0][0]', 'maybe'],
  'a Map': ['const m = [new Map([["k", 1]]), new Map()]; m[r].set("k", 9); m[0].get("k")', 'maybe'],
  'an object under a chosen name': ['const m = { p: { a: 1 }, q: { a: 2 } }; m["pq"[r]].a = 9; m.p.a', 'maybe'],
  'a chosen name': ['const o = { a: 1, b: 2 }; o["ab"[r]] = 9; o.a', 'maybe'],
  'a chosen name read before': ['const o = { a: 1, b: 2 }; o.a; o["ab"[r]] = 9; o.a', 'maybe'],
  'a chosen name in a copy': ['const o = { a0: 1, a1: 2 }; o["a" + r] = 9; ({ ...o }).a0', 'maybe'],
  'another field': ['O[0].b = 7; O[r].a = 9; O[0].b'],
  'another list': ['const P = [{ a: 3 }]; O[r].a = 9; P[0].a'],
  'written again since': ['O[r].a = 9; O[0].a = 5; O[0].a'],
  'a Map written again since': ['const m = [new Map(), new Map()]; m[r].set("k", 9); m[0].set("k", 5); m[0].get("k")'],
  'a name written again since': ['const o = { a: 1, b: 2 }; o["ab"[r]] = 9; o.a = 4; o.a'],
  'a name that this one cannot be': ['const o = { a0: 1, b: 2 }; o["a" + r] = 9; o.b'],
  'only read': ['O[r].a; O[0].a + O[1].a'],
};
for (const [name, [code, how]] of Object.entries(WROTE))
  test(`written where a reading chose it: ${name}`, { skip }, async () => {
    const from = await handedOut(
      `const r = (${R} * 2) | 0; ${OBJECTS} Symbol.for(String(eval(${JSON.stringify(code)})));`,
    );
    assert.deepEqual(new Set(from.map(([, one]) => one)), new Set(how ? [`Math.random:${how}`] : []));
  });
test('a reading in a chosen place has what chose it beside its own source', { skip }, async () => {
  const said = async (code) =>
    (await handedOut(`const r = (${R} * 2) | 0, l = ['q' + Date.now(), 'b']; ${code}`)).map(([, from]) => from);
  assert.ok((await said('Symbol.for(l[r]);')).every((from) => from.includes('Math.random:choice')));
  assert.deepEqual(await said('l[r]; Symbol.for(l[0]);'), ['Date.now:value']);
});

for (const [name, [code, how]] of Object.entries(PLACED))
  test(`a place that a reading chose: ${name}`, { skip }, async () => {
    const from = await handedOut(`const r = (${R} * 2) | 0; Symbol.for(String(eval(${JSON.stringify(code)})));`);
    assert.deepEqual(new Set(from.map(([, one]) => one)), new Set(how ? [`Math.random:${how}`] : []));
  });

// Where slice() ends says how many entries there are, and nothing about any of them. r is 0 or 1.
const COUNTED = {
  // [program, sources of what is handed out]
  'an entry': ['[5, 6, 7, 8].slice(0, 2 + r)[1]'],
  'a byte': ['new Uint8Array([5, 6, 7, 8]).slice(0, 2 + r)[1]'],
  'an entry behind a chosen start': ['[5, 6, 7, 8].slice(r, 3)[0]', 'choice'],
  'an entry counted from the end': ['[5, 6, 7, 8].slice(-2 - r, 4)[0]', 'choice'],
  'a byte behind a chosen start': ['new Uint8Array([5, 6, 7, 8]).slice(r, 3)[0]', 'choice'],
  'an entry that was cut out': ['[5, 6, 7, 8].splice(0, 2 + r)[1]'],
  'an entry cut out at a chosen place': ['[5, 6, 7, 8].splice(r, 2)[1]', 'choice'],
  'how many were cut out': ['[5, 6, 7, 8].splice(0, 2 + r).length', 'choice'],
  'an entry of a list that was put behind another': ['[1, 2].concat([5, 6, 7, 8].slice(0, 2 + r))[2]'],
  // Another length moves these, or takes another entry
  'an entry behind such a list': ['[5, 6, 7, 8].slice(0, 2 + r).concat(9)[2]', 'choice'],
  'the last entry': ['[5, 6, 7, 8].slice(0, 2 + r).at(-1)', 'choice'],
  'the last byte': ['new Uint8Array([5, 6, 7, 8]).slice(0, 2 + r).at(-1)', 'choice'],
  'the last entry, taken off': ['[5, 6, 7, 8].slice(0, 2 + r).pop()', 'choice'],
  'the last entries': ['[5, 6, 7, 8].slice(0, 2 + r).slice(-1)[0]', 'choice'],
  'the last bytes': ['new Uint8Array([5, 6, 7, 8]).slice(0, 2 + r).subarray(-1)[0]', 'choice'],
  'the last entry, cut out': ['[5, 6, 7, 8].slice(0, 2 + r).splice(-1)[0]', 'choice'],
  'written over the last byte': ['new Uint8Array([5, 6, 7, 8]).slice(0, 2 + r).fill(1, -1)[1]', 'choice'],
  'turned round': ['[5, 6, 7, 8].slice(0, 2 + r).reverse()[0]', 'choice'],
  'the first entry': ['[5, 6, 7, 8].slice(0, 2 + r).shift()'],
  'all added up': ['[5, 6, 7, 8].slice(0, 2 + r).reduce((a, b) => a + b)', 'choice'],
  'asked of every entry': ['[5, 6, 7, 8].slice(0, 2 + r).every((x) => x < 7)', 'choice'],
  'an entry that is not there': ['[5, 6, 7, 8].slice(0, 2 + r)[3]', 'choice'],
  'a byte that is not there': ['new Uint8Array([5, 6, 7, 8]).slice(0, 2 + r)[3]', 'choice'],
  'how many entries': ['[5, 6, 7, 8].slice(0, 2 + r).length', 'choice'],
  'how many bytes': ['new Uint8Array(4).slice(0, 2 + r).length', 'choice'],
  'how long a window is': ['new Uint8Array(4).subarray(0, 2 + r).byteLength', 'choice'],
  'how long a window onto a buffer is': ['new Uint8Array(new Uint8Array(4).buffer, 0, 2 + r).length', 'choice'],
  'how many in a copy': ['[...[5, 6, 7, 8].slice(0, 2 + r)].length', 'choice'],
  'how many after map()': ['[5, 6, 7, 8].slice(0, 2 + r).map((x) => x + 1).length', 'choice'],
  'how long the buffer is': ['new Uint8Array(4).slice(0, 2 + r).buffer.byteLength', 'choice'],
  'how many bytes in a copy': ['new Uint8Array(4).slice(0, 2 + r).slice().length', 'choice'],
};
for (const [name, [code, how]] of Object.entries(COUNTED))
  test(`where a list ends was chosen: ${name}`, { skip }, async () => {
    const from = await handedOut(`const r = (${R} * 2) | 0; Symbol.for(String(eval(${JSON.stringify(code)})));`);
    assert.deepEqual(new Set(from.map(([, one]) => one)), new Set(how ? [`Math.random:${how}`] : []));
  });
test('a whole list tells what chose how long it is, beside its entries', { skip }, async () => {
  for (const list of ['[65, q, 67, 68]', 'new Uint8Array([65, q, 67, 68])']) {
    const { recording } = await run(
      `const r = (Math.random() * 2) | 0, q = Date.now() & 63; Symbol.for(${list}.slice(0, 3 + r));`,
      true,
      undefined,
      ['--steps'],
    );
    const { handed } = follow(recording.records);
    const said = (one) => one.pieces.flatMap((p) => [...p.from].map(([name, how]) => `${name}:${how}`));
    const [length] = handed.filter(({ path }) => path.at(-1) === 'length');
    assert.deepEqual(said(length), ['Math.random:choice']);
    assert.match(length.pieces[0].text, /^[34]$/);
    const others = handed.filter((one) => one !== length).flatMap(said);
    assert.deepEqual(new Set(others), new Set(['Date.now:value']));
  }
  const texts = await handedOut(
    `const l = [5, 6, 7].slice(0, 2 + ((${R} * 2) | 0)); Symbol.for(l.join()); Symbol.for(JSON.stringify(l));`,
  );
  assert.ok(texts.every(([, from]) => from.includes('Math.random')));
});

test('what a function is given with `...` keeps its sources, whatever is spread', { skip }, async () => {
  const said = async (code) => {
    const [found] = await handedOut(`const r = ${R}, all = (...a) => a.join('_'); Symbol.for(String(${code}));`);
    return found?.[1] ?? 'constant';
  };
  const [sure, may] = ['Math.random:value', 'Math.random:maybe'];
  const wanted = {
    'all(...new Float64Array([r, 2]))': sure,
    'all(...new Float64Array([r, 2])).split("_")[1]': 'constant',
    '((...a) => a[1])(...new Float64Array([r, 2]))': 'constant',
    '(function () { return arguments[1]; })(0, ...new Float64Array([r, 2]))': sure,
    'all(1, ...String(r))': sure,
    'all(1, ..."abc")': 'constant',
    '((...a) => a[2])(1, ...("x" + r))': sure,
    '((...a) => a[1])(1, ...("x" + r))': 'constant',
    'all(1, ...new Set([r, 2]))': sure,
    '((...a) => a[1])(1, ...new Set([r, 2]))': may,
    'all(1, ...new Map([[r, 2]]))': sure,
    'all(1, ...[r].values())': sure,
    'all(1, ...(function* () { yield r; })())': sure,
    'all(1, ...new Set([5, 2]))': 'constant',
    'new (class { constructor(...a) { this.a = a; } })(1, ...String(r)).a.join("")': sure,
    'all.call(null, 1, ...new Set([r]))': sure,
  };
  const found = {};
  for (const code of Object.keys(wanted)) found[code] = await said(code);
  assert.deepEqual(found, wanted);
});

function programs(seed) {
  let state = seed;
  let next = 1000;
  const any = (n) => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return (state >> 8) % n;
  };
  const value = () => (any(3) ? String(next++) : R);
  const literal = () => `[${Array.from({ length: any(5) }, value).join(', ')}]`;
  const l = () => `l${any(3)}`;
  const place = () => any(7) - 2;
  const lines = [
    () => `${l()}.push(${value()}, ${value()});`,
    () => `${l()}.unshift(${value()});`,
    () => `out(${l()}.pop());`,
    () => `out(${l()}.shift());`,
    () => `${l()}.reverse();`,
    () => `${l()}.sort();`,
    () => `${l()}.splice(${place()}, ${any(3)}, ${value()});`,
    () => `${l()} = ${l()}.splice(${place()}, ${any(3)});`,
    () => `${l()} = ${l()}.slice(${place()}, ${place()});`,
    () => `${l()} = ${l()}.concat(${l()}, ${value()});`,
    () => `${l()} = [...${l()}, ${value()}, ...${l()}];`,
    () => `out(${l()}.at(${place()}));`,
    () => `${l()}[${any(6)}] = ${value()};`,
    () => `for (const x of ${l()}) out(x);`,
    () => `${l()}.length = ${any(4)};`,
    () => `m.set(${any(4)}, ${value()});`,
    () => `out(m.get(${any(4)}));`,
    () => `for (const x of m.values()) out(x);`,
    () => `o = { ...o, k${any(3)}: ${value()} };`,
    () => `Object.assign(o, { k${any(3)}: ${value()} });`,
    () => `out(o.k${any(3)});`,
    () => `${l()} = ${l()}.filter((x) => x);`,
    () => `${l()} = ${l()}.map((x) => x);`,
    () => `${l()}.fill(${value()});`,
    () => `out(${l()}.find((x) => x > 1000));`,
    () => `out(${l()}.join(' ').split(' ')[${any(3)}]);`,
    () => `((...r) => out(r[1]))(...${l()});`,
  ];
  return [
    `let l0 = ${literal()}, l1 = ${literal()}, l2 = ${literal()}, o = {}; const m = new Map();`,
    ...Array.from({ length: 25 }, () => lines[any(lines.length)]()),
  ].join('\n');
}
test('an entry that was written under a text key is in the text of the list', { skip }, async () => {
  const all = await handedOut(`
const a = [1, 2, 3], o = {};
for (const k in a) (a[k] = ${R}), (o[k] = a[k]);
let all = '';
for (const x of a) all += x;
Symbol.for(all);
Symbol.for(a.join());
Symbol.for(JSON.stringify(a));
Symbol.for(JSON.stringify(o));
Symbol.for(String.fromCharCode(...a.map((x) => 65 + x * 9)));`);
  assert.equal(all.length, 5);
  for (const [text, from] of all) assert.match(from, /Math\.random:value/, text);
});
test('a field under a name that was read is met under its number too', { skip }, async () => {
  const all = await handedOut(`
const o = {}, name = String((${R} * 3) | 0);
o[name] = 7;
Symbol.for('a' + o[1]);
o[1] = 5;
Symbol.for('b' + o[1]);`);
  assert.deepEqual(
    all.map(([text, from]) => [text[0], from]),
    [['a', 'Math.random:maybe']],
  );
});
test('random programs: no constant has a reading for certain, and no reading is lost', { skip }, async () => {
  for (let seed = 1; seed <= 25; seed++) {
    const code = programs(seed * 7919);
    const all = await handedOut(`const out = (x) => Symbol.for(String(x));\n${code}`);
    const wrong = all.filter(([text, from]) => !isReading(text) && /Math\.random:value/.test(from));
    assert.deepEqual(wrong, [], code);
    const { result } = await run(`const all = [], out = (x) => all.push(String(x));\n${code}\nall.join('|')`, false);
    const readings = result.split('|').filter(isReading).length;
    assert.equal(all.filter(([text, from]) => isReading(text) && from).length, readings, code);
  }
});
