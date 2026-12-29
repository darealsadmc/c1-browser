// Whether two formulas give the same: proven, refuted, tested or open, and never more than is known.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { inputsFor } from '../src/chosen-inputs.js';
import { equal, isEqual } from '../src/equal.js';
import { calculate, formulaOf, unknownsOf } from '../src/expression.js';
import { asQuestion } from '../src/formula-smt.js';
import { text } from '../src/formula.js';
import { ask, hasSolver, solverFolder } from '../src/solver.js';

const noSolver = hasSolver() ? false : 'z3-solver is not installed (C1_Z3 names its folder)';
const about = (a, b, options) => equal(formulaOf(a), formulaOf(b), options);

test('a formula reads as it was written, and gives what JavaScript gives', () => {
  const x = 0x89abcdef | 0;
  const y = 77;
  const s = 'hello';
  const known = new Map(Object.entries({ x, y, s, 'r[3]': 9 }));
  for (const [source, expected] of [
    ['(x ^ y) + 2 * (x & y)', (x ^ y) + 2 * (x & y)],
    ['-x >>> 3 | ~y << 2', (-x >>> 3) | (~y << 2)],
    ['x > y ? x : y && 0 || 5', 5],
    ['Math.imul(x, y) % 1000', Math.imul(x, y) % 1000],
    ['s.charCodeAt(1) + s.length', NaN],
    ['String(y) + s.slice(1, 3)', '77el'],
    ['typeof s + !y', 'stringfalse'],
    ['BigInt.asUintN(8, BigInt(y) * 7n)', BigInt.asUintN(8, 77n * 7n)],
    ['r[3] ** 2 / 4', 81 / 4],
  ]) {
    const f = formulaOf(source);
    const got = calculate(f, new Map([...known, ['s.length', undefined]]), { s: 'text' });
    assert.ok(isEqual(got, expected), `${source}: ${String(got)}`);
    assert.equal(text(formulaOf(text(f))), text(f), source);
  }
  for (const wrong of ['x = 5', 'x; y', 'x) + (y', '() => 1', 'x++', 'f(...x)', 'new Date()', ''])
    assert.throws(() => formulaOf(wrong), Error, wrong);
});

test('a difference is shown with an input that is easy to look at', async () => {
  const cases = [
    ['x | y', 'x + y', { x: 1, y: 1 }],
    ['x === 123456789 ? 1 : 0', '0', { x: 123456789 }],
    ['x / 2 | 0', 'x >> 1', { x: -1 }],
    ['x * 3', 'x * 3 | 0', null], // Only where 32 bits are not enough
    ['1n * BigInt(x)', 'x', { x: 0 }],
  ];
  for (const [a, b, inputs] of cases) {
    const { verdict, counter } = await about(a, b);
    assert.equal(verdict, 'refuted', `${a} and ${b}`);
    if (inputs) assert.deepEqual(Object.fromEntries(counter.inputs), inputs, a);
    // The answer can be checked without us.
    const names = [...counter.inputs.keys()];
    const [x, y] = [a, b].map((f) => new Function(...names, `return ${f}`)(...counter.inputs.values()));
    assert.deepEqual([counter.a.value, counter.b.value], [x, y]);
    assert.notStrictEqual(x, y);
  }
  // Whole numbers of 32 bits do not show it, fractions do.
  const sum = ['(x ^ y) + 2 * (x & y)', 'x + y'];
  assert.equal((await about(...sum)).verdict, 'tested');
  assert.equal((await about(...sum, { kinds: { x: 'number' } })).verdict, 'refuted');
  // An error is a result too.
  assert.deepEqual((await about('x + 1n', 'x + 1')).counter.a, { error: 'TypeError' });
  assert.equal((await about('x + 1n', 'x * 2n')).verdict, 'tested');
});

test('few inputs are all tried, which is a proof; otherwise it says why there is none', async () => {
  const all = await about("String(b * 2) + '!'", "`${b + b}`".replace(/.*/, "String(b + b) + '!'"), { kinds: { b: 'u8' } }); // prettier-ignore
  assert.deepEqual([all.verdict, all.cases, all.by], ['proven', 256, 'every input was tried']);
  const tested = await about('x + y', 'y + x');
  assert.deepEqual([tested.verdict, tested.cases, tested.why], ['tested', 5000, 'The solver was not asked']);
  assert.equal((await about('x * 1', 'x')).verdict, 'tested');
  assert.equal((await about('0 * x', '0')).hasSign, true);
  assert.equal((await about('r[3] + 1', 'r[3] + 1')).by, 'they are the same formula');
  await assert.rejects(about('x', 'x', { kinds: { x: 'i33' } }), /x cannot be i33/);
  await assert.rejects(about('x', 'x', { kinds: { z: 'i32' } }), /Not in the formulas: z. They have x/);
  // The same every time, on every computer.
  assert.deepEqual([...inputsFor(['i32', 'text'], [5], 300)], [...inputsFor(['i32', 'text'], [5], 300)]);
});

test('what cannot be proven is only tested, with the reason', { skip: noSolver }, async () => {
  for (const [a, b, why, kinds] of [
    ['x / 4 * 4', 'x', /a division can give a fraction/],
    ['x * y * 1', 'y * x', /can pass 2 \*\* 53/],
    ['a + 1', 'a - -1', /a can be any number/, { a: 'number' }],
    ['x % y * 1', 'x % y', /divide by zero/],
    ['x + 1n', 'x * 1n', /mixed/],
    ['s.slice(0) + 1', "s + '1'", /s can be any text/, { s: 'text' }],
  ]) {
    const found = await about(a, b, { kinds, solver: true });
    assert.equal(found.verdict, 'tested', `${a} and ${b}: ${JSON.stringify(found.counter)}`);
    assert.match(found.why, why);
  }
});

test('proofs of the solver', { skip: noSolver }, async () => {
  for (const [a, b, kinds] of [
    ['(x ^ y) + 2 * (x & y)', 'x + y'],
    ['Math.imul(x, x) - Math.imul(y, y) | 0', 'Math.imul(x + y, x - y)'],
    ['BigInt.asUintN(64, x * 3n)', 'BigInt.asUintN(64, (x << 1n) + x)', { x: 'u64' }],
    ['x % 3 === 0 && x % 5 === 0', 'x % 15 === 0'],
    ['Math.max(x, y) + Math.min(x, y)', 'x + y'],
  ]) {
    const found = await about(a, b, { kinds, solver: true, seconds: 20 });
    assert.deepEqual([found.verdict, found.by], ['proven', 'the solver Z3'], `${a} and ${b}: ${found.why}`);
  }
  // One input in four billion, and it is none of those that are tried: only the solver finds it.
  const odd = ['Math.imul(x, 0x9e3779b1) === 0x12345678 ? 1 : 0', '0'];
  assert.equal((await about(...odd)).verdict, 'tested');
  const found = await about(...odd, { solver: true, seconds: 20 });
  assert.deepEqual([found.verdict, found.by], ['refuted', 'the solver Z3']);
  assert.equal(Math.imul(found.counter.inputs.get('x'), 0x9e3779b1), 0x12345678);
});

test('without an answer in its time it is open', { skip: noSolver }, async () => {
  // 2 ** 61 - 1 is a prime, so the two are the same. To know that somebody has to look for its factors.
  const sides = ['BigInt(x) * BigInt(y) === 2305843009213693951n ? 1 : 0', '0'];
  const found = await about(...sides, { kinds: { x: 'u32', y: 'u32' }, solver: true, seconds: 1 });
  assert.deepEqual([found.verdict, found.why], ['open', 'The solver had no answer after 1 seconds']);
  assert.equal(found.cases, 5000);
});

// Random formulas: for a fixed input the solver has to know exactly one result, the one that JavaScript gives.
const LEAVES = { i32: ['x', 'y'], u32: ['u'], u8: ['b'], bool: ['t'] };
const KINDS = Object.fromEntries(Object.entries(LEAVES).flatMap(([kind, names]) => names.map((n) => [n, kind])));
const TWO = [
  '+',
  '-',
  '*',
  '&',
  '|',
  '^',
  '<<',
  '>>',
  '>>>',
  '%',
  '<',
  '<=',
  '>',
  '>=',
  '===',
  '!==',
  '==',
  '&&',
  '||',
];
const ONE = ['neg', 'not', '!', 'bool', 'i8', 'u8', 'i16', 'u16', 'i32', 'u32', 'number'];
const NUMBERS = [0, 1, -1, 2, 5, 31, 32, 255, 65535, 16777619, -559038737, 0x7fffffff, 4294967295];
const BIGS = [0n, 1n, -1n, 7n, 0x100000001b3n, -(2n ** 63n)];
function randomFormula(any, deep, isBig) {
  const go = () => randomFormula(any, deep - 1, isBig);
  if (!deep || any(6) === 0) {
    if (isBig) return any(2) ? ['var', ['p', 'q'][any(2)]] : ['num', BIGS[any(BIGS.length)]];
    const names = Object.keys(KINDS);
    return any(3) ? ['var', names[any(names.length)]] : ['num', NUMBERS[any(NUMBERS.length)]];
  }
  if (isBig) {
    const shape = any(6);
    if (shape === 0) return ['call', ['asUintN', 'asIntN'][any(2)], null, ['num', [8, 32, 64][any(3)]], go()];
    if (shape === 1) return [['<<', '>>'][any(2)], go(), ['num', BigInt(any(70))]];
    if (shape === 2) return [['neg', 'not'][any(2)], go()];
    if (shape === 3) return ['%', go(), ['num', [3n, -7n, 2n ** 40n][any(3)]]];
    return [['+', '-', '*', '&', '|', '^'][any(6)], go(), go()];
  }
  const shape = any(12);
  if (shape < 2) return [ONE[any(ONE.length)], go()];
  if (shape === 2) return ['?', go(), go(), go()];
  if (shape === 3) return ['imul', go(), go()];
  if (shape === 4) return ['call', ['min', 'max'][any(2)], null, go(), go()];
  if (shape === 5) return ['call', 'abs', null, go()];
  return [TWO[any(TWO.length)], go(), go()];
}
test('the solver calculates like JavaScript', { skip: noSolver }, async () => {
  let x = 12345;
  const any = (n) => (x = (Math.imul(x, 1103515245) + 12345) >>> 0) % 65521 % n; // prettier-ignore
  const big = { p: 'i64', q: 'u64' };
  const queries = [];
  const missing = new Map();
  for (let n = 0; n < 4000; n++) {
    const isBig = n % 3 === 0;
    const kinds = isBig ? big : KINDS;
    const f = randomFormula(any, 2 + (n % 3), isBig);
    const names = Object.keys(kinds);
    const [input] = [...inputsFor(Object.values(kinds), [any(1e9)], 1 + any(40))].slice(-1);
    const values = new Map(names.map((name, k) => [name, input[k]]));
    let asked;
    let expected;
    try {
      const result = calculate(f, values, kinds);
      const all = [...values].map(([name, v]) => ['===', ['var', name], ['num', v]]);
      const isInput = all.reduce((a, b) => ['&&', a, b]);
      // Not (input and not the result) for all: no input that is this one gives anything else.
      // As a control, some are asked about a wrong result, which this input does not give.
      const isWrong = n % 5 === 0;
      const other = typeof result === 'boolean' ? !result : typeof result === 'bigint' ? result + 1n : result + 1;
      const differs = ['&&', isInput, ['!==', f, ['num', isWrong ? other : result]]];
      expected = isWrong ? 'sat' : 'unsat';
      asked = asQuestion(differs, ['num', false], unknownsOf([differs], kinds), kinds).question;
    } catch (e) {
      const why = e.name === 'Unprovable' ? e.message : `error ${e.name}`;
      missing.set(why, (missing.get(why) ?? 0) + 1);
      continue;
    }
    queries.push({ f, values, asked, expected });
  }
  assert.ok(queries.length > 1500, `${queries.length} of 4000: ${JSON.stringify([...missing])}`);
  const answer = await ask(queries.map((q) => `(push)\n${q.asked}\n(check-sat)\n(pop)`).join('\n'), { seconds: 40 });
  const lines = answer.trim().split('\n');
  assert.equal(
    lines.length,
    queries.length,
    lines.find((l) => /error/.test(l)),
  );
  for (const [n, line] of lines.entries()) {
    const { f, values, expected } = queries[n];
    assert.equal(line, expected, `${text(f)} for ${[...values].map(([k, v]) => `${k}=${v}`).join(', ')}`);
  }
});

test('the solver may read its own folder and nothing else', { skip: noSolver }, () => {
  const probe = `const tries = { read: () => require('fs').readFileSync(${JSON.stringify(import.meta.filename)}),
    write: () => require('fs').writeFileSync('x', ''), start: () => require('child_process').execSync('echo') };
    for (const [name, go] of Object.entries(tries)) try { go(); console.log(name, 'allowed'); } catch (e) { console.log(name, e.code); }`;
  const source = fs.readFileSync(new URL('../src/solver.js', import.meta.url), 'utf8');
  const [, rights] = /const rights = (\[.*?\]);/s.exec(source);
  const list = new Function('folder', 'script', `return ${rights}`)(solverFolder(), path.resolve('none'));
  assert.ok(list.includes('--permission'));
  const { stdout } = spawnSync(process.execPath, ['--no-warnings', ...list, '-e', probe], { encoding: 'utf8' });
  assert.equal(stdout.replace(/\r/g, ''), 'read ERR_ACCESS_DENIED\nwrite ERR_ACCESS_DENIED\nstart ERR_ACCESS_DENIED\n');
});
