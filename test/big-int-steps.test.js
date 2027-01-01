// The step trace has BigInts: those written in the code, and those that the code works out. A VM that calculates with
// them can so be read like any other.
import assert from 'node:assert/strict';
import test from 'node:test';
import { measure } from '../bench/language/measure.js';
import '../src/formula.js';
import { calculate, codesOf, OTHER, Shadow, stepsOf } from '../src/shadow.js';
import { StepCheck } from '../src/step-check.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './with-big-ints.js';

const HUGE = 1n << 16000n;

test(
  'constants of the code and values on the way are read with their sign and all their digits',
  { skip },
  async () => {
    const source = `const f = (x) => {
    const small = x * 3n, below = -x - 0x1234567890abcdef1234567890abcdefn;
    let n = small ^ 0xffffffffffffffffn;
    try { n = x + 1; } catch { n ^= 0n; }
    try { n = x / 0n; } catch { n ^= 0n; }
    n++;
    return [small, below, n, x & 0n, x << 16000n, x << 20000n, x > 4n, typeof x, \`\${x}\`];
  };
  f(BigInt(Number('5')));`;
    const [records] = await traceOf(source);
    const constants = [...codesOf(records).values()].flatMap((code) => code.constants);
    for (const n of [3n, 0x1234567890abcdef1234567890abcdefn, 2n ** 64n - 1n])
      assert.ok(constants.includes(n), String(n));
    const stored = [];
    const shadow = new Shadow(records, { write: (cell, node) => stored.push(node.v) });
    shadow.run(stepsOf(records));
    const below = -5n - 0x1234567890abcdef1234567890abcdefn;
    const expected = [15n, below, (15n ^ (2n ** 64n - 1n)) + 1n, 0n, 5n * HUGE, OTHER, true, 'bigint', '5'];
    assert.deepEqual(stored.slice(-expected.length), expected);
    // The reader that only checks steps over them, and what is behind them is still read rightly.
    const check = new StepCheck(records);
    check.run().end();
    assert.equal(check.odd, 0);
    assert.equal(check.holes.length, 0);
  },
);

test(
  'a script that catches the error of a text and a BigInt in one calculation is read to its end',
  { skip },
  async () => {
    const [records] = await traceOf(`let s = 0, n = BigInt(7);
    for (const f of [() => '5' - n, () => n * '5', () => 'a' | n, () => '3' % n]) try { s = f(); } catch { s++; } s;`);
    const steps = stepsOf(records);
    assert.equal(new Shadow(records, {}).run(steps).next, steps.length);
  },
);

const OPERATIONS = {
  'a constant': ['String(BigInt(x) * 3n)', [5], [6], ['12345678901234567890'], [7]],
  'two constants in another order than in the text': ['String((BigInt(x) + 7n) * 3n - 7n)', [5], [6], [70], [0]],
  'the counter of a loop': [
    '(() => { let n = 0n, sum = 1n; while (n < BigInt(x)) { n++; sum *= n; } return String(sum); })()',
    [5],
    [6],
    [20],
    [3],
  ],
  '64 bits of a hash': [
    'String(BigInt.asUintN(64, (BigInt(x) ^ 0xcbf29ce484222325n) * 0x100000001b3n))',
    [97],
    [98],
    [5],
    ['18446744073709551615'],
  ],
  'one below 0': ['String(-BigInt(x) - 1n)', [5], [6], [0], ['-7']],
  'one compared with a number': ['[BigInt(x) == y, BigInt(x) > y, BigInt(x) === 5n]', [5, 4], [7, 6], [1, 2], [9, 9]],
};
for (const [name, [code, ...inputs]] of Object.entries(OPERATIONS))
  test(`an instruction with a BigInt is read: ${name}`, { skip }, async () => {
    const { mark, why } = (await measure([{ of: name, code, inputs }])).get(name);
    assert.equal(mark, 'exact', why);
  });

test('what V8 answers with an error, and what is too long for the trace, is not known', () => {
  const cases = [
    ['+', 1n, 1, OTHER],
    ['*', 2n, undefined, OTHER],
    ['/', 1n, 0n, OTHER],
    ['**', 2n, -1n, OTHER],
    ['>>>', 8n, 1n, OTHER],
    ['number', 8n, undefined, OTHER],
    ['<<', 1n, 10n ** 12n, OTHER],
    ['>>', 1n, -(10n ** 12n), OTHER],
    ['**', 2n, 10n ** 12n, OTHER],
    ['*', HUGE, HUGE, OTHER],
    ['*', -HUGE, HUGE, OTHER],
    ['+', 1n, 2n, 3n],
    ['+', 'a', 2n, 'a2'],
    ['-', '5', 2n, OTHER],
    ['|', 2n, 'a', OTHER],
    ['-', 1n, HUGE, 1n - HUGE],
    ['==', 1n, 1, true],
    ['===', 1n, 1, false],
    ['<', 1n, 1.5, true],
    ['neg', 5n, undefined, -5n],
    ['not', 5n, undefined, -6n],
    ['!', 0n, undefined, true],
  ];
  for (const [op, a, b, is] of cases) assert.equal(calculate(op, a, b), is, `${op} ${a} ${b}`);
});

test('formulas with a BigInt can be compared, and 3n is not 3', () => {
  const [big, small] = [['num', 3n], ['num', 3]]; // prettier-ignore
  assert.notEqual(JSON.stringify(big), JSON.stringify(small));
  assert.equal(JSON.stringify(big), JSON.stringify(['num', 3n]));
});
