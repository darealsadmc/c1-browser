// A VM that keeps its position in its memory and makes a new memory for each function of the program that it calls.
// The position is then at the same entry, or under the same name, but of another object.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const [INPUT, SET, LESS, ADD, IF, CALL, END, SUB, RET, MUL] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
const FACT = 20;
const SMALL = 47;
// fact(a) + fact(b), with fact(n) = n < 2 ? 1 : fact(n - 1) * n. Registers are numbers, the argument is in 1.
const PROGRAM = [
  ...[INPUT, 1, 0, CALL, 2, 1, FACT, INPUT, 3, 1, CALL, 4, 3, FACT, ADD, 5, 2, 4, END, 5],
  ...[SET, 2, 2, LESS, 3, 1, 2, IF, 3, SMALL, SET, 2, 1, SUB, 3, 1, 2, CALL, 4, 3, FACT, MUL, 5, 4, 1, RET, 5],
  ...[SET, 2, 1, RET, 2],
];
const vm = ({ made, at, back, keep }) => {
  const next = `code[m${at}++]`;
  const three = (what) => `x = ${next}; y = ${next}; m[x] = m[y] ${what} m[${next}]`;
  const handlers = {
    [INPUT]: `x = ${next}; m[x] = d[${next}]`,
    [SET]: `x = ${next}; m[x] = ${next}`,
    [LESS]: three('<'),
    [ADD]: three('+'),
    [SUB]: three('-'),
    [MUL]: three('*'),
    [IF]: `x = ${next}; y = ${next}; if (m[x]) m${at} = y`,
    [CALL]: `x = ${next}; y = ${next}; z = ${next};
      n = ${made}; n${at} = z; n${back} = m; n${keep} = x; n[1] = m[y]; m = n`,
    [RET]: `x = m[${next}]; y = m${keep}; m = m${back}; m[y] = x`,
    [END]: `out = m[${next}]; on = false`,
  };
  const list = Object.values(handlers).map((body) => `() => { ${body}; }`);
  return (a, b) => `(function (d) {
    const code = [${PROGRAM}];
    let on = true, out, x, y, z, n, m = ${made};
    m${at} = 0;
    const H = [${list}];
    while (on) H[code[m${at}++]]();
    return out;
  })([${a}, ${b}])`;
};
const FORMS = {
  'an entry of a list': { made: '[]', at: '[9]', back: '[10]', keep: '[11]' },
  'an entry of an object': { made: '{}', at: '[114]', back: '[115]', keep: '[116]' },
  'a field of an object': { made: '{}', at: '.at', back: '.back', keep: '.keep' },
};
const factorial = (n) => (n < 2 ? 1 : n * factorial(n - 1));

for (const [name, form] of Object.entries(FORMS)) {
  test(`a position in memory that is new for each call: ${name}`, { skip }, async () => {
    const [records] = await traceOf(vm(form)(4, 3));
    const choice = await chooseVm(records, resultOf);
    // The address to go back to lies in the memory of the program, which could write over it.
    assert.equal(readingOf(choice).state, 'assumed');
    assert.match(readingOf(choice).assumed.join(), /address to go back to/);
    const { lifted, explained } = choice.chosen;
    assert.equal(explained.score.stepsExplained, lifted.steps.length);
    const { code, params } = decompile(lifted, explained);
    const program = new Function(`return ${code}`)();
    for (const [a, b] of [[5, 2], [1, 6], [2, 2]]) // prettier-ignore
      assert.equal(program(...params.map(({ value }) => ({ 4: a, 3: b })[value] ?? (form.made === '[]' ? [] : {}))), factorial(a) + factorial(b), code); // prettier-ignore
  });
}

// Each function of the program is a new call of the interpreter with memory of its own, and the handlers lie in that
// memory as well. The handler that made the call goes on with the result.
const STARTED = (a, b) => `(function (d) {
  const code = [${PROGRAM}];
  const at = 114, over = 115, given = 116;
  const next = (m) => code[m[at]++];
  const three = (what) => (m) => { const x = next(m), y = next(m); m[x] = what(m[y], m[next(m)]); };
  const HANDLERS = {
    ${INPUT + 40}: (m) => { const x = next(m); m[x] = d[next(m)]; },
    ${SET + 40}: (m) => { const x = next(m); m[x] = next(m); },
    ${LESS + 40}: three((x, y) => x < y),
    ${ADD + 40}: three((x, y) => x + y),
    ${SUB + 40}: three((x, y) => x - y),
    ${MUL + 40}: three((x, y) => x * y),
    ${IF + 40}: (m) => { const x = next(m), y = next(m); if (m[x]) m[at] = y; },
    ${CALL + 40}: (m) => { const x = next(m), y = next(m); m[x] = start(next(m), m[y]); },
    ${RET + 40}: (m) => { m[given] = m[next(m)]; m[over] = true; },
    ${END + 40}: (m) => { m[given] = m[next(m)]; m[over] = true; },
  };
  function start(address, argument) {
    const m = {};
    for (const n in HANDLERS) m[n] = HANDLERS[n];
    m[at] = address;
    m[1] = argument;
    m[over] = false;
    while (!m[over]) m[code[m[at]++] + 40](m);
    return m[given];
  }
  return start(0);
})([${a}, ${b}])`;

test('an interpreter that starts itself with new memory gives functions', { skip }, async () => {
  const [records] = await traceOf(STARTED(4, 3));
  const choice = await chooseVm(records, resultOf);
  // What the memory of each function begins with was the same each time, and nothing proves that it is constant.
  assert.equal(readingOf(choice).state, 'assumed');
  const { lifted, explained } = choice.chosen;
  assert.ok(lifted.runs.length > 5);
  assert.equal(explained.score.stepsExplained, lifted.steps.length);
  const { code, params } = decompile(lifted, explained);
  assert.match(code, /const f20 = function/);
  const program = new Function(`return ${code}`)();
  const given = params.map(({ value }) => ({ 4: 5, 3: 2 })[value] ?? (typeof value === 'number' ? value : {}));
  assert.equal(program(...given), factorial(5) + factorial(2), code);
});
