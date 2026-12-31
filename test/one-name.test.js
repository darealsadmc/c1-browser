// One object, one name (src/one-name.js), and what the new formulas take.
import assert from 'node:assert/strict';
import test from 'node:test';
import { giveOneName } from '../src/one-name.js';
import { Ref } from '../src/shadow.js';

const LEVELS = 60; // Written out, the formula would have 2 ** 60 parts
function deep(name) {
  let f = ['cell', ['var', name], ['num', 0]];
  for (let n = 0; n < LEVELS; n++) f = ['^', f, f];
  return f;
}
const stretch = (reads, effects, more = {}) => {
  return { reads: new Map(reads), effects, conditions: [], aliases: [], calls: [], known: new Map(), ...more };
};
const effect = (place, f, v) => ({ place, target: null, f, v });

test('formulas that share their parts still do so under the new name', () => {
  const list = new Ref(1, 'array', 'array');
  const [f, other] = [deep('f4.r0'), deep('f9.r1')];
  const known = new Map([[JSON.stringify(['cell', ['var', 'f4.r0'], ['num', 1]]), 5]]);
  const steps = [
    { run: 0, stretches: [stretch([['c1.list', list]], [effect('f4.r0', ['var', 'c1.list'], list)])] },
    { run: 0, stretches: [stretch([['f4.r0', list]], [effect('f4.r2', f, 1)], { known })] },
    { run: 0, stretches: [stretch([['f4.r0', list]], [effect('f4.r3', f, 1), effect('f4.r5', other, 1)])] },
  ];
  assert.deepEqual([...giveOneName(steps)], [['f4.r0', 'c1.list']]);
  const [, second, third] = steps.map((s) => s.stretches[0]);
  let [now] = second.effects.map((e) => e.f);
  assert.equal(third.effects[0].f, now, 'two steps have one formula');
  assert.equal(third.effects[1].f, other, 'nothing in it has a new name');
  for (; now[0] === '^'; [, now] = now) assert.equal(now[1], now[2]);
  assert.deepEqual(now, ['cell', ['var', 'c1.list'], ['num', 0]]);
  assert.deepEqual([...second.known], [['["cell",["var","c1.list"],["num",1]]', 5]]);
});
