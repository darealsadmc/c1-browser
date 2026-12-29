import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { PROGRAMS, answerOf, build } from '../bench/blind/index.js';

for (const nested of [false, true]) {
  test(`the blind VM gives the answers of its source, ${nested ? 'with a VM inside it' : 'one VM'}`, () => {
    for (const name of Object.keys(PROGRAMS)) {
      for (const seed of [1, 2, 3, 4, 5]) {
        const { code, inputs, unseen } = build(name, { seed, nested });
        const run = vm.runInThisContext(code);
        for (const given of [...inputs, ...unseen])
          assert.equal(run(...given), answerOf(name, given), `${name} ${seed}`);
      }
    }
  });
}

test('two builds of the blind VM share neither numbers nor names', () => {
  const [one, other] = [1, 2].map((seed) => build('cipher', { seed }));
  const numbers = ({ truth }) => truth.outer.handlers.map(({ number }) => number).join();
  assert.notEqual(numbers(one), numbers(other));
  assert.notEqual(one.code.slice(0, 40), other.code.slice(0, 40));
});

test('one opcode of the blind VM means different things while it runs', () => {
  const { truth } = build('cipher', { seed: 1 });
  const meanings = Map.groupBy(truth.outer.listing, ({ number }) => number);
  const changing = [...meanings.values()].filter((rows) => new Set(rows.map(({ handler }) => handler)).size > 1);
  assert.ok(changing.length > 10, `${changing.length}`);
});
