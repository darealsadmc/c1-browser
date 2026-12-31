// #434: classes that a handler makes or uses, with a parent, fields and private names. Which constructor `super()` runs
// follows from the classes, and where V8 leaves the call out, the new object shows only behind it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { skip } from './hook.js';
import { answer, KINDS, read, runs } from './one-instruction.js';

const P = 'class P { constructor(a) { this.a = a; } f() { return this.a + 1; } get two() { return this.a * 2; } } ';
// [what the handler does, what stands before the interpreter]
const FORMS = {
  'super() with arguments': [
    'r[t] = new Q(y).a + new Q(x.length).f();',
    `${P}class Q extends P { constructor(a) { super(a * 2); } f() { return super.f() * 3; } }`,
  ],
  'no constructor': ['r[t] = new Q(y).f() + x.length;', `${P}class Q extends P {}`],
  'no constructor at all': ['const o = new Q(); o.k = y; r[t] = o.k + x.length;', 'class E {} class Q extends E {}'],
  'an empty parent': [
    'r[t] = new Q(y).z + x.length;',
    'class E {} class Q extends E { constructor(a) { super(); this.z = a; } }',
  ],
  'fields and three classes': [
    'const o = new R(y); r[t] = o.a + o.b * 10 + o.c * 100 + x.length;',
    `${P}class Q extends P { b = this.a + 2; } class R extends Q { constructor(a) { super(a * 2); this.c = 3; } }`,
  ],
  'a private field': [
    'r[t] = new Q(y).more(x.length);',
    `${P}class Q extends P { #n = 4; more(k) { this.#n += k; return this.#n * this.a; } }`,
  ],
  'a getter through super': [
    'r[t] = new Q(y).two + x.length;',
    `${P}class Q extends P { get two() { return super.two * 3; } }`,
  ],
  'a parent that gives something else': [
    'const o = new Q(y); r[t] = o.a + o.b + x.length;',
    'class P { constructor(a) { return { a: a * 2 }; } } class Q extends P { constructor(a) { super(a); this.b = 3; } }',
  ],
  'a class of its own': [
    `class P { constructor(a) { this.a = a; } f() { return this.a + y; } }
     class Q extends P { #k = x.length; f() { return super.f() * this.#k; } } r[t] = new Q(y).f();`,
    '',
  ],
  'a class that a function makes': [
    'const M = (B) => class extends B { g() { return this.a * 3; } }; r[t] = new (M(P))(y).g() + x.length;',
    P,
  ],
  'a list with methods': [
    'const l = new L(); l.push(y, x.length); r[t] = l.sum();',
    `class L extends Array { sum() { return this[0] * 2 + this[1]; }
     push(...a) { return super.push(...a.map((v) => v + 1)); } }`,
  ],
  'an error': [
    'try { throw new F(y); } catch (e) { r[t] = e.message + e.a + x.length; }',
    'class F extends Error { constructor(a) { super("m" + a); this.a = a; } }',
  ],
  'a spread': [
    'r[t] = new Q(...x).n + y;',
    'class P { constructor(...all) { this.n = all.length; } } class Q extends P { b = 1; }',
  ],
  'a length in a field': ['const o = {}, all = [...x]; o.n = all.length * 2; r[t] = o.n + y;', ''],
  'an entry in a field': ['const o = {}, all = [...x]; o.n = all[0]; r[t] = o.n + y;', ''],
};
// What cannot be told has to say so: the object of a class of the interpreter is more than its fields.
const SAYS_SO = {
  'the name of the class': ['r[t] = new Q(y).constructor.name + x.length;', `${P}class Q extends P {}`],
  'its prototype': [
    'const o = new Q(y); r[t] = (Object.getPrototypeOf(o) === Q.prototype) + "," + o.a;',
    `${P}class Q extends P {}`,
  ],
  'a parent that the program picks': [
    'const o = new (class extends K[y % 2] { g() { return this.a; } })(y); r[t] = o.g() + x.length;',
    `${P}class R { constructor(a) { this.a = a * 100; } } const K = [P, R];`,
  ],
};
const INPUTS = [
  [[5, 12, 7, 30], 6, 11],
  [[1, 2, 3], 2, 0],
  [[8], 7, 9],
  [[4, 4], 0, 1],
];
const EACH_TIME = /^s\d+\.(\w+) being \1: so it was each time$/;
for (const [kind, scriptOf] of Object.entries(KINDS)) {
  for (const [name, [does, own]] of Object.entries(FORMS))
    test(`${kind}: ${name}`, { skip }, async () => {
      const source = scriptOf(does, own);
      const vm = await read(source, INPUTS[0]);
      assert.ok(vm.made, 'no program was found');
      if (vm.state !== 'checked') assert.ok(vm.made.rests.length, `${vm.state}\n${vm.made.code}`);
      for (const rest of vm.made.rests) assert.match(rest, EACH_TIME);
      for (const inputs of INPUTS)
        assert.equal(runs(vm, inputs, INPUTS[0]), answer(source, inputs), `${inputs}\n${vm.made.code}`);
    });
  for (const [name, [does, own]] of Object.entries(SAYS_SO))
    test(`${kind}, no answer that is wrong: ${name}`, { skip }, async () => {
      const { state, made } = await read(scriptOf(does, own), INPUTS[0]);
      assert.doesNotMatch(state ?? 'open', /^(checked|exact|assumed)$/, made?.code);
    });
}
