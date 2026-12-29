// A handler that writes into the VM's own program. If that depends on the input, the program asks for the recorded one.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const PROGRAM = [1, 7, 3, 1, 9, 2, 10, 3, 1, 9, 1, 8, 2, 5];
const script = (handler, isPassed) => (x) => `(function (x${isPassed ? ', c' : ''}) {
  ${isPassed ? '' : `const c = [${PROGRAM}];`}
  let p = 0, h = 77;
  while (true) switch (c[p++]) {
    case 1: h = Math.imul(h, 31) + c[p++] | 0; break;
    case 2: h = h ^ 3; break;
    case 3: h = h * 3 | 0; break;
    case 5: return h;
    case 10: ${handler}; h = h + x[0] | 0; break;
  }
})(${JSON.stringify(x)}${isPassed ? `, [${PROGRAM}]` : ''})`;
const read = async (source) => {
  const choice = await chooseVm((await traceOf(source))[0], resultOf);
  return { ...choice, reading: readingOf(choice) };
};
const run = (source) => (0, eval)(source); // Our own code, see above

const ASKED = {
  'an operand': 'c[9] = x[1]',
  'an operand that is calculated': 'c[9] = c[9] + x[1] - 9',
  'a place': 'c[x[1]] = 40',
  'an instruction': 'c[12] = x[1] - 7',
  'by a method': 'c.fill(40, x[1], x[1] + 1)',
  'an operand from a place that got something else since': 'const t = x[1]; x[1] = 3; c[9] = t',
};
for (const isPassed of [false, true])
  for (const [name, handler] of Object.entries(ASKED))
    test(
      `what the input writes into the program is asked for: ${name}${isPassed ? ', in a program that came in' : ''}`,
      { skip },
      async () => {
        const source = script(handler, isPassed);
        const { chosen, reading } = await read(source([5, 9]));
        assert.match(reading.state, /^(checked|fits)$/, JSON.stringify(reading));
        const { code, params } = decompile(chosen.lifted, chosen.explained);
        const made = new Function('stopped', `return ${code}`)((why) => {
          throw Object.assign(new Error(why), { isStop: true });
        });
        // Entry 0 or 1 of the input, and not one of the program with the same number in it.
        const isInput = ({ f, value }) => f?.[0] === 'cell' && value === [5, 9][f[2][1]];
        const said = [
          [5, 9],
          [6, 9],
          [-3, 9],
          [5, 7],
          [5, 11],
        ].map((x) => {
          try {
            const given = params.map((q) =>
              isInput(q) ? x[q.f[2][1]] : q.value?.what === 'Array' ? [...PROGRAM] : q.value,
            );
            assert.equal(made(...given), run(source(x)), `with ${x}\n${code}`);
            return 'right';
          } catch (error) {
            if (!error.isStop) throw error;
            return 'stops';
          }
        });
        assert.deepEqual(said, ['right', 'right', 'right', 'stops', 'stops'], code);
      },
    );

test('a program that rewrites itself without the input is not asked for anything', { skip }, async () => {
  const { chosen, reading } = await read(
    script('for (let i = p; i < c.length; i++) c[i] ^= 0; c[9] += 1', true)([5, 9]),
  );
  // The trial can not change what is read as code and as a value.
  assert.match(reading.state, /^(checked|fits)$/, JSON.stringify(reading));
  assert.doesNotMatch(decompile(chosen.lifted, chosen.explained).code, /==/); // Only the ends of the loop are asked for
});

test('an argument that is a number itself is asked for as well', { skip }, async () => {
  const plain = (y) =>
    script('c[9] = y')([5, 9]).replace('(function (x)', '(function (x, y)').replace('([5,9])', `([5,9], ${y})`);
  const { chosen, reading } = await read(plain(9));
  assert.match(reading.state, /^(checked|fits)$/, JSON.stringify(reading));
  const { code, params } = decompile(chosen.lifted, chosen.explained);
  const stops = new Function('stopped', `return ${code}`)(() => {
    throw new Error('stops');
  });
  const at = params.findIndex(({ value }) => value === 9);
  assert.ok(at >= 0, code);
  const run9 = (v) => stops(...params.map(({ value }, n) => (n === at ? v : value)));
  assert.equal(run9(9), run(plain(9)));
  assert.throws(() => run9(8), /stops/);
});
