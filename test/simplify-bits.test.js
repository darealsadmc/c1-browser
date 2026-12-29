// Mixed bit arithmetic back to short formulas, where only what is proven counts.
import assert from 'node:assert/strict';
import test from 'node:test';
import { equal } from '../src/equal.js';
import { formulaOf } from '../src/expression.js';
import { text } from '../src/formula.js';
import { proofVerbs } from '../src/proof-verbs.js';
import { simplify } from '../src/simplify-bits.js';
import { hasSolver } from '../src/solver.js';

const skip = hasSolver() ? false : 'z3-solver is not installed (C1_Z3 names its folder)';
const solver = { solver: true, seconds: 20 };

test('formulas whose short form is known', { skip }, async () => {
  for (const [long, short, kinds] of [
    ['(x ^ y) + 2 * (x & y)', 'x + y'],
    ['(x | y) - (x & y)', 'x ^ y'],
    ['(x & ~y) | (~x & y)', 'x ^ y'],
    ['((x ^ 0x1234) & 0xff) ^ (0x1234 & 0xff)', 'x & 255'],
    ['7 * (x & y) + 3 * (x ^ y) - 3 * (x | y) + 4 * (x | y) - 4 * (x ^ y)', '(x & y) * 8'],
    ['(a | b) + (a | c) - (a | b | c) - (a | (b & c))', '0'],
    ['Math.imul(x, x + 1) & 1', '0'],
    ['((r[1] ^ r[2]) + 2 * (r[1] & r[2])) ^ s.charCodeAt(i)', 's.charCodeAt(i) ^ r[1] + r[2]'],
    ['BigInt.asUintN(64, (x ^ y) + 2n * (x & y))', 'BigInt.asUintN(64, x + y)', { x: 'u64', y: 'u64' }],
    // One mix inside of another.
    ['((((x ^ 90) + 2 * (x & 90)) ^ y) + 2 * (((x ^ 90) + 2 * (x & 90)) & y)) >>> 0', 'x + (y + 90) >>> 0'],
  ]) {
    const found = await simplify(formulaOf(long), { ...solver, kinds });
    assert.equal(text(found.formula), short, long);
    assert.ok(found.proven.length > 0 && found.after < found.before);
  }
});

test('what is short already, or has nothing shorter that is the same, stays as it is', { skip }, async () => {
  for (const f of ['x / 3', 'x + y', '(x & 255) << 8 | x >>> 8 & 255', "s.slice(1) + '!'"]) {
    const found = await simplify(formulaOf(f), solver);
    assert.equal(text(found.formula), text(formulaOf(f)));
    assert.deepEqual([found.proven, found.open], [[], []], f);
  }
  // It looks like 0, and it is not: only one of four billion numbers gives 1.
  const odd = formulaOf('Math.imul(x, 0x9e3779b1) === 0x12345678 ? 1 : 0');
  const { formula, open } = await simplify(odd, solver);
  assert.notEqual(text(formula), '0');
  assert.equal(open.length, 0);
  assert.notEqual((await equal(odd, formula, solver)).verdict, 'refuted');
});

test('what is only tested is told, and never put in the place of the formula', async () => {
  const mixed = formulaOf('(x ^ y) + 2 * (x & y)');
  const { formula, open, proven } = await simplify(mixed);
  assert.equal(text(formula), text(mixed));
  assert.equal(proven.length, 0);
  assert.deepEqual([text(open[0].to), open[0].verdict, open[0].why], ['x + y', 'tested', 'The solver was not asked']);
  // Few inputs need no solver.
  const small = await simplify(formulaOf('(x ^ y) + 2 * (x & y)'), { kinds: { x: 'u8', y: 'u8' } });
  assert.deepEqual([text(small.formula), small.proven[0].by], ['x + y', 'every input was tried']);
  // For fractions it is not true.
  const any = await simplify(mixed, { kinds: { x: 'number', y: 'number' } });
  assert.ok(!any.open.some((o) => text(o.to) === 'x + y'));
});

test('another sign of zero is told, where a step or the whole has one', async () => {
  const kinds = { x: 'u8' };
  const signed = await simplify(formulaOf('(x ^ x) + ~((~x | x) - ~x) + 1'), { kinds });
  assert.equal(text(signed.formula), '-x');
  assert.equal(signed.hasSign, true);
  assert.ok(signed.proven.some((p) => p.hasSign));
  const plain = await simplify(formulaOf('(x ^ y) + 2 * (x & y)'), { kinds: { x: 'u8', y: 'u8' } });
  assert.equal(plain.hasSign, undefined);
  const { simplify: verb } = proofVerbs({ str: () => ({}), int: () => ({}), flag: () => ({}) });
  const said = await verb.run({ formula: '(x ^ x) + ~((~x | x) - ~x) + 1', kinds: 'x=u8' });
  assert.match(said.note, /one gives 0 and the other -0/);
});

test('a BigInt that would fill the memory is left out and not calculated', { timeout: 60000 }, async () => {
  const kinds = { x: 'i64', y: 'i64' };
  const found = await equal(formulaOf('x << y'), formulaOf('(x << y) + 0n'), { kinds });
  assert.equal(found.verdict, 'tested');
  assert.ok(found.cases > 100 && found.cases < 5000, `${found.cases}`);
  assert.equal((await equal(formulaOf('1n << 1000000n'), formulaOf('x'), { kinds: { x: 'i64' } })).verdict, 'open');
});
