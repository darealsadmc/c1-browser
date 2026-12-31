// #434: getters and setters that an instruction defines itself. The program has them as well then, since something else
// may look at the object: a later instruction, JSON.stringify(), or a name that is worked out.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { skip } from './hook.js';
import { answer, KINDS, read, runs } from './one-instruction.js';

const FORMS = {
  'a getter that uses a variable': 'const o = { get v() { return y * 2; } }; r[t] = o.v + x.length;',
  'a getter that uses its object': 'const o = { n: y, get v() { return this.n * 2; } }; r[t] = o.v + x.length;',
  'a setter that changes a list':
    'const l = [], o = { set v(w) { l.push(w * 2); } }; o.v = y; o.v = x.length; r[t] = l.join();',
  'one that is read and written': 'const o = { n: y, get v() { return this.n; }, set v(w) { this.n = w * 2; } }; o.v += x.length; o.v++; r[t] = o.v;', // prettier-ignore
  'a write to one without a setter': 'const o = { get v() { return y; } }; o.v = 9; r[t] = o.v + x.length;',
  'names that are no words':
    'const o = { get 0() { return y * 2; }, get "a b"() { return x.length; } }; r[t] = o[0] + o["a b"];',
  'one that takes the place of another': 'const o = { get v() { return y * 2; } }, k = o.v; o.__defineGetter__("v", () => y * 5); r[t] = k + "," + o.v;', // prettier-ignore
  __defineSetter__:
    'const o = { n: 0 }; o.__defineSetter__("v", function (w) { this.n = w * 2; }); o.v = y; r[t] = o.n;',
  __lookupGetter__: 'const o = { get v() { return y * 2; } }; r[t] = o.__lookupGetter__("v").call(o) + x.length;',
  'taken apart': 'const { v, a } = { get v() { return y * 2; }, a: 1 }; r[t] = v + a;',
};
// What the handler looks up under `Object` was the same each time, and the state says so.
const OF_OBJECT = {
  'Object.defineProperty with both': 'const o = {}; Object.defineProperty(o, "v", { get() { return this.n; }, set(w) { this.n = w + y; } }); o.v = x.length; r[t] = o.v;', // prettier-ignore
  'a plain value in its place': 'const o = { get v() { return y * 2; } }, k = o.v; Object.defineProperty(o, "v", { value: y + 1 }); r[t] = k + "," + o.v;', // prettier-ignore
  'a name that is worked out':
    'const o = { get ["v" + y]() { return y * 2; } }; r[t] = Object.keys(o).join() + o["v" + y];',
  'an object that inherits it': 'const o = Object.create({ get v() { return y * 2; } }); r[t] = o.v + x.length;',
  'the order of the fields': 'r[t] = JSON.stringify({ a: 1, get v() { return y * 2; }, b: x.length, c: 4 });',
};
const INPUTS = [
  [[5, 12, 7, 30], 6, 11],
  [[1, 2, 3], 2, 0],
  [[8], 7, 9],
  [[4, 4], 0, 1],
];
const all = [...Object.entries(FORMS), ...Object.entries(OF_OBJECT)];
async function answers(source, isOfObject) {
  const vm = await read(source, INPUTS[0]);
  const { state, made } = vm;
  if (isOfObject)
    for (const rest of made.rests) assert.match(rest, /^s\d+\.(Object|JSON) being \1: so it was each time$/);
  else assert.equal(state, 'checked', made?.code ?? state);
  for (const inputs of INPUTS)
    assert.equal(runs(vm, inputs, INPUTS[0]), answer(source, inputs), `${inputs}\n${made.code}`);
  return vm;
}
for (const [name, does] of all)
  for (const [kind, scriptOf] of Object.entries(KINDS))
    test(`${kind}: ${name}`, { skip }, () => answers(scriptOf(does, ''), name in OF_OBJECT));

// Several instructions share the object. The three numbers behind one: a register to write, and two operands.
const vmOf = (kind, code, ...ops) => {
  const parts = ops.map((o) => `const t = c[p++], x = c[p++], y = c[p++]; ${o}`);
  return kind === 'switch'
    ? `(function (a, b, d) { const c = [${code}], r = [a, b, d]; let p = 0;
        for (;;) switch (c[p++]) { ${parts.map((o, n) => `case ${n + 1}: { ${o} break; }`).join(' ')} case 0: return r[c[p]]; } })`
    : `(function (a, b, d) { const c = [${code}], r = [a, b, d]; let p = 0, out;
        const H = [function () { out = r[c[p]]; }, ${parts.map((o) => `function () { ${o} }`).join(', ')}];
        while (out === undefined) H[c[p++]](); return out; })`;
};
const BOTH = 'r[t] = { n: r[x], get v() { return this.n * 2; }, set v(w) { this.n = w + 1; } };';
const GETTER = 'const q = r[x]; r[t] = { n: 0, get v() { return q * 2; } };';
const PLAIN = 'r[t] = { n: r[x], v: r[y] };';
const [READ, JOIN, WRITE] = ['r[t] = r[x][y];', "r[t] = String(r[x]) + '|' + String(r[y]);", 'r[t][x] = r[y];'];
const [V, N] = ["'v'", "'n'"];
const PROGRAMS = {
  'read in another instruction': [
    [1, 3, 1, 0, 2, 4, 3, V, 1, 5, 2, 0, 2, 6, 5, V, 3, 7, 4, 6, 0, 7],
    GETTER,
    READ,
    JOIN,
  ],
  'read there, as plain fields are': [[1, 3, 1, 0, 4, 5, 1, 2, 2, 4, 3, V, 2, 6, 5, V, 2, 8, 5, N, 3, 7, 4, 6, 3, 7, 7, 8, 0, 7], BOTH, READ, JOIN, PLAIN], // prettier-ignore
  'read again when its object changed': [[1, 3, 1, 0, 2, 4, 3, V, 4, 3, N, 2, 2, 5, 3, V, 4, 3, N, 1, 3, 7, 4, 5, 0, 7], BOTH, READ, JOIN, WRITE], // prettier-ignore
  'written in another instruction': [[1, 3, 1, 0, 5, 8, 1, 2, 4, 3, V, 2, 4, 8, V, 1, 2, 4, 3, V, 2, 5, 8, V, 2, 6, 3, N, 3, 7, 4, 5, 3, 7, 7, 6, 0, 7], BOTH, READ, JOIN, WRITE, PLAIN], // prettier-ignore
  'taken away in another instruction': [[1, 3, 1, 0, 3, 4, 3, V, 2, 3, V, 2, 3, 5, 3, V, 4, 7, 4, 5, 0, 7], GETTER, 'delete r[t][x]; r[t][x] = r[y];', READ, JOIN], // prettier-ignore
};
for (const [name, [code, ...ops]] of Object.entries(PROGRAMS))
  for (const kind of Object.keys(KINDS)) test(`${kind}: ${name}`, { skip }, () => answers(vmOf(kind, code, ...ops)));

// Which of two properties is read hangs on the input here. Another one than in the recording has to end the program.
test('a name that meets that of a getter for some inputs only is not called right for all', { skip }, async () => {
  const source = KINDS.switch(
    'const o = { v1: 7, get ["v" + (y % 2)]() { return y * 2; } }; r[t] = o.v1 + x.length;',
    '',
  );
  const vm = await read(source, INPUTS[0]);
  if (vm.state === 'none') return;
  for (const inputs of INPUTS) {
    const want = answer(source, inputs);
    try {
      assert.equal(runs(vm, inputs, INPUTS[0]), want, vm.made.code);
    } catch (e) {
      assert.match(e.message, /never went another way|not explained/);
    }
  }
});
