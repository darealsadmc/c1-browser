// #434: functions of a handler that a built-in one calls, also those of Map, and the lists of constants
// inside of a literal that such code begins with: `new Map([[1, y], [2, 5]])`.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { skip } from './hook.js';
import { answer, KINDS, read, runs } from './one-instruction.js';

const FORMS = {
  'a Map, into a list': 'const l = []; new Map([[1, y], [2, 5]]).forEach((v, k) => l.push(k * v)); r[t] = l.join();',
  'a Map, into a number': 'let n = 0; new Map([[1, y], [2, 5]]).forEach((v, k) => { n += k * v; }); r[t] = n;',
  'a Set': 'const l = []; new Set(x).forEach((v) => l.push(v * y)); r[t] = l.join();',
  'an object as this': 'const l = []; x.forEach(function (v) { this.push(v + y); }, l); r[t] = l.join();',
  getOrInsertComputed: 'const m = new Map([[1, 7]]); r[t] = [m.getOrInsertComputed(y, (k) => k * 2), m.get(1)].join();',
  'a list that getOrInsertComputed makes': 'const m = new Map(); m.getOrInsertComputed(y, () => []).push(x.length); r[t] = m.get(y).join();', // prettier-ignore
  'entries of a Map': 'const l = []; for (const [k, v] of new Map([[1, y], [2, 5]])) l.push(k * v); r[t] = l.join();',
  'lists in a list': 'const l = [[1, y], [2, 5], [3]]; l[1][0] = x.length; r[t] = l.map((v) => v.join("-")).join();',
  'an object in an object': 'const o = { a: y, b: { c: 1 } }; o.b.c++; r[t] = o.b.c + o.a;',
  'a list by a number of the program': 'const l = [[1, 2], [3, 4]]; r[t] = l[y % 2][0] + x.length;',
};
// What the handler looks up by a name was the same each time, and the state says so.
const BY_NAME = {
  'a typed array': 'let n = 0; Uint8Array.from(x).forEach((v) => { n += v * y; }); r[t] = n;',
  'a typed array that is mapped': 'r[t] = Uint8Array.from(x).map((v) => v + y).join();',
  'from() with a function': 'r[t] = Uint8Array.from(x, (v) => v + y).join();',
  'objects deep in a literal': 'const o = { a: y, b: { c: 1, d: [1, 2, { e: 5 }] }, f: x.length }; o.b.d[2].e += y; o.b.d.push(y); r[t] = JSON.stringify(o);', // prettier-ignore
  'only constants': 'r[t] = JSON.stringify({ a: 1, b: { c: 2 } }) + y;',
};
const INPUTS = [
  [[5, 12, 7, 30], 6, 11],
  [[1, 2, 3], 2, 0],
  [[8], 7, 9],
  [[4, 4], 0, 1],
];
for (const [name, does] of Object.entries({ ...FORMS, ...BY_NAME }))
  for (const [kind, scriptOf] of Object.entries(KINDS))
    test(`${kind}: ${name}`, { skip }, async () => {
      const source = scriptOf(does, '');
      const vm = await read(source, INPUTS[0]);
      if (name in FORMS) assert.equal(vm.state, 'checked', vm.made?.code ?? vm.state);
      else for (const rest of vm.made.rests) assert.match(rest, /^s\d+\.(\w+) being \1: so it was each time$/);
      for (const inputs of INPUTS)
        assert.equal(runs(vm, inputs, INPUTS[0]), answer(source, inputs), `${inputs}\n${vm.made.code}`);
    });

// What a function does with a list that it makes is a part of its call, and is not counted once more behind that.
test('the length of a list that a call gave is asked, not counted', { skip }, async () => {
  const body =
    'const names = (o) => { const l = []; for (const k in o) l.push(k); return l; }; r[t] = names(x).length * y;';
  const { made } = await read(KINDS.switch(body, ''), INPUTS[0]);
  assert.doesNotMatch(made?.code ?? '', /\.length \+ \d/);
});
