// A program that hands a function of the script to a built-in one, as in `[v].map((x) => x + 1)`.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { isClosed } from '../src/named-functions.js';
import { traceOf } from '../src/step-traces.js';
import { programOf, vmOf, wronglyRead } from './analysis.js';
import { skip } from './hook.js';

// r[0] = a, r[1] = b; three rounds of r[0] = handed(r[0]) * 3 + b, and r[0] ^ b in the end
const CODE = [2, 0, 3, 0, 4, 0, 1, 2, 0, 3, 0, 4, 0, 1, 2, 0, 3, 0, 4, 0, 1, 5, 0, 1, 6, 0];
const source = (handed, a, b, more = '') => `(function (a, b) {
  const c = [${CODE}], r = [a, b]; let p = 0; ${more}
  for (;;) switch (c[p++]) {
    case 2: { const t = c[p++]; r[t] = [r[t]].map(${handed})[0]; break; }
    case 3: { const t = c[p++]; r[t] = r[t] * 3 | 0; break; }
    case 4: { const t = c[p++]; r[t] = r[t] + r[c[p++]] | 0; break; }
    case 5: { const t = c[p++]; r[t] = r[t] ^ r[c[p++]]; break; }
    case 6: return r[c[p++]];
  }
})(${a}, ${b})`;
const read = async (...given) => {
  const [records] = await traceOf(source(...given));
  const found = await vmOf(records);
  return { reading: found.reading, made: programOf(found) };
};
const stopped = (why) => {
  throw Object.assign(new Error(why), { isStop: true });
};
const runs = ({ params, code }, a, b) => {
  const given = [a, b];
  return new Function('stopped', `return ${code}`)(stopped)(...params.map(({ value }) => (value === 7 || value === 3 ? given[[7, 3].indexOf(value)] : value))); // prettier-ignore
};

test('a function that uses nothing from outside stands in the code', { skip }, async () => {
  for (const handed of ['(x) => x + 1', 'function (x) {\n  // one more\n  return Math.abs(x) + 1;\n}']) {
    const { made, reading } = await read(handed, 7, 3);
    assert.match(made.code, /^ {2}const fn\d+ = /m, made.code);
    assert.doesNotMatch(made.code, /function:/);
    for (const given of ['7, 3', '1, 2', '40, 9'].map((t) => t.split(', ').map(Number)))
      assert.equal(runs(made, ...given), vm.runInNewContext(source(handed, ...given)), made.code);
    assert.match(reading.state, /^(checked|fits)$/, JSON.stringify(reading));
  }
});

test('a function that uses a variable of the interpreter gets its value', { skip }, async () => {
  const { made, reading } = await read('(x) => x + k', 7, 3, 'let k = 1;');
  assert.match(made.code, /const make\d+ = \(k\) => \(x\) => x \+ k;/, made.code);
  for (const given of ['7, 3', '1, 2', '40, 9'].map((t) => t.split(', ').map(Number)))
    assert.equal(runs(made, ...given), vm.runInNewContext(source('(x) => x + k', ...given, 'let k = 1;')), made.code);
  assert.match(reading.state, /^(checked|fits)$/, JSON.stringify(reading));
});

test('any other function has a name, and says what is missing when it is called', { skip }, async () => {
  // It reads a register, which the program has no list for.
  const { made, reading } = await read('(x) => x + r[1]', 7, 3);
  assert.doesNotMatch(made.code, /function:/);
  assert.throws(() => runs(made, 7, 3), /uses more than what it is given/, made.code);
  assert.equal(reading.state, 'open', JSON.stringify(reading));
});

test('which functions do the same wherever they stand', () => {
  const closed = ['(x) => x', 'function f(n) { return n ? f(n - 1) : undefined; }', '(x) => [x].map((y) => y + x)'];
  for (const text of [...closed, 'function (w) { this.n = w; }', '({ get v() { return this.n; } })'])
    assert.ok(isClosed(text), text);
  const open = [
    '(x) => x + k',
    '() => this',
    'function () { return this; }',
    '() => this.n',
    '() => arguments[0]',
    'add(x) { return x; }',
  ];
  for (const text of [...open, 'class A {}', '() => { k = 1; }', '() => new.target', ''])
    assert.ok(!isClosed(text), text);
});

test('a program whose code does not parse is never better than open', { skip }, async () => {
  const { reading } = await wronglyRead(source('(x) => x + 1', 7, 3), (text) =>
    text.replace(/\bfn\d+\b/g, 'function:3:239'),
  );
  assert.match(reading.state, /^(open|wrong)$/, JSON.stringify(reading));
});
