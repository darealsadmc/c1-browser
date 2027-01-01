// Random programs, and whether what is said of their texts is true: with another reading, what is called untouched must
// stay as it was. Two programs that agree, such as one in JavaScript and one in Rust, can both be wrong; this cannot.
import assert from 'node:assert/strict';
import test from 'node:test';
import { skip } from './hook.js';
import { dice, programOf, traced, untrue } from './taint-programs.js';

const SEEDS = 60;
test('what is called untouched does not change with a reading', { skip, timeout: 120_000 }, async () => {
  const codes = Array.from({ length: SEEDS }, (_, n) => programOf(n + 1, { inputs: 3, size: 12 }));
  const { odd, programs } = await traced(codes);
  assert.equal(odd, 0);
  let judged = 0;
  for (const [n, program] of programs.entries()) {
    if (!program) continue; // It threw
    const found = await untrue(program, dice(n + 1));
    judged += found.judged;
    assert.deepEqual(
      found.wrong.map(({ why, before, now }) => ({ why, before, now })),
      [],
      `seed ${n + 1}:\n${program.code}`,
    );
  }
  assert.ok(judged > 1000, `only ${judged} pieces were looked at`);
});
