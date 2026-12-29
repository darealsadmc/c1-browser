// Instructions that make numbers of texts and letters of numbers. What V8 gave for the recorded input must not hide
// what the function does with another one, or when the page has put another function in its place.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { evaluate, text } from '../src/formula.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const vm =
  (what, before = '') =>
  (x) => `(function (x) { ${before}
    const C = [1, 2, 3, 2, 3, 1, 4], r = [x, 0]; let p = 0;
    while (true) switch (C[p++]) {
      case 1: r[1] = r[1] + 1; break;
      case 2: r[1] = String(r[1]) + (${what}); break;
      case 3: r[1] = r[1] + ':'; break;
      case 4: return r[1];
    }
  })(${JSON.stringify(x)})`;

// Name -> [the script, the recorded input, others]
const CASES = {
  'parseInt without a radix': [vm('parseInt(x)'), '12', ['0x1f', '08', ' 7a', '', 'z', '1e3', 12.7]],
  'parseInt with a radix that comes in': [vm("parseInt('101', x)"), 2, [3, 10, 16, 0, 1, 37, 36]],
  'parseInt with a radix that changes': [vm('parseInt(x, 2 + String(r[1]).length)'), '11', ['7', 'ff', '102', '']],
  'a letter and its number': [vm('String.fromCharCode(x).charCodeAt(0)'), 66, [67, 65535, 65536, 65601, -1, 1.5, 'k']],
  'a letter of a number above 65535': [vm('String.fromCharCode(x).charCodeAt(0)'), 65601, [67, 65536, -1]],
  'a letter of a constant above 65535': [vm('String.fromCharCode(65601).charCodeAt(0) + x'), 1, [2, 'a']],
  'several letters': [vm('String.fromCharCode(x, x + 1, 65)'), 66, [67, 65535, 65536, -1, 1.5]],
  'fromCharCode under another name': [vm('f(x)', 'const f = String.fromCharCode;'), 66, [67, 65601]],
  'fromCodePoint under another name': [vm('f(x)', 'const f = String.fromCodePoint;'), 66, [67, 0x1f600]],
  'fromCharCode that the page replaced': [
    vm('String.fromCharCode(x)', "String.fromCharCode = (n) => 'n' + n;"),
    66,
    [67, 65601],
  ],
  'parseInt that the page replaced': [vm('parseInt(x)', "globalThis.parseInt = (n) => n + '!';"), '12', ['1.5', 'x']],
};
for (const [name, [script, seen, others]] of Object.entries(CASES))
  test(`an instruction is right for new inputs: ${name}`, { skip }, async () => {
    const [records] = await traceOf(script(seen));
    const choice = await chooseVm(records, resultOf);
    assert.match(readingOf(choice).state, /^(checked|assumed)$/);
    const { code, params } = decompile(choice.chosen.lifted, choice.chosen.explained);
    for (const x of [seen, ...others]) {
      const given = params.map(({ value }) => (value === seen ? x : value));
      assert.equal(runInNewContext(`(${code})(...given)`, { given }), runInNewContext(script(x)), `${x}\n${code}`);
    }
  });

// `String.fromCharCode = String.fromCodePoint` still has the wrong name in the code: the answer may not call it right.
test('a function that another one of the language replaced is not called checked', { skip }, async () => {
  const scripts = [
    [vm('String.fromCharCode(x)', 'String.fromCharCode = String.fromCodePoint;'), 66],
    [vm('parseInt(x)', 'globalThis.parseInt = parseFloat;'), '12.5'],
  ];
  for (const [script, seen] of scripts) {
    const [records] = await traceOf(script(seen));
    assert.match(readingOf(await chooseVm(records, resultOf)).state, /^(differs|none)$/);
  }
});

test('formulas of them are worked out and written as JavaScript', () => {
  const none = ['num', undefined, null, 'undefined'];
  const call = (name, ...args) => ['call', name, none, ...args.map((v) => ['num', v])];
  assert.equal(evaluate(call('parseInt', '1f', 16), {}), 31);
  assert.equal(evaluate(call('parseInt', '010'), {}), 10);
  assert.equal(evaluate(call('fromCharCode', 65601, 66), {}), 'AB');
  assert.equal(text(call('fromCharCode', 65)), 'String.fromCharCode(65)');
  assert.equal(text(['call', 'fromCharCode', ['var', 'own'], ['num', 65]]), 'own.fromCharCode(65)');
});
