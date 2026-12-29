// Variables of an interpreter that closures share keep the name that its script gave them.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decompile } from '../src/decompile.js';
import { explain } from '../src/explain.js';
import { lift } from '../src/lift.js';
import { run, skip } from './hook.js';

// r1 counts down from the input and `total` collects; `Q` is a name that says nothing.
const source = (n) => `(function (input) {
  const program = [1, 1, 2, 1, 5, 3, 1, 4, 1, 2, 6];
  const registers = [0, input];
  let total = 0, position = 0, Q = 1;
  const handlers = {
    1() { total = total + registers[program[position++]]; },
    2() { Q = Q * 3 + registers[program[position++]]; },
    5() { registers[1] = registers[1] - 1; },
    3() { position += 1; },
    4() { const to = program[position++]; if (registers[to] > 0) position = 0; else position += 1; },
    6() { position = -1; },
  };
  while (position >= 0) handlers[program[position++]]();
  return total + ':' + Q;
})(${n})`;
const expected = (n) => {
  let [total, q] = [0, 1];
  for (; n > 0; n--) [total, q] = [total + n, q * 3 + n];
  return `${total}:${q}`;
};

test('names of the script stand in the decompiled code, short ones do not', { skip }, async () => {
  const { recording, result } = await run(source(5), true, null, ['--steps']);
  // Only the hook in the browser writes the names yet, so here they are added in its form: slot and name, in order.
  const names = ['program', 'registers', 'total', 'position', 'Q'].map((name, n) => [n + 2, name]);
  const named = { kind: 'ContextNames', fields: { object: 3, value: JSON.stringify(names) } };
  const lifted = lift([...recording.records, named]);
  const explained = explain(lifted);
  assert.equal(explained.score.explained, explained.score.opcodes);
  const { code } = decompile(lifted, explained);
  assert.match(code, /\btotal \+= /, code);
  assert.doesNotMatch(code, /\bQ\b|\bposition\b/, code);
  assert.equal(result, expected(5));
  assert.equal(new Function(`return ${code}`)()(7), expected(7));
});
