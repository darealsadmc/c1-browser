// Functions with thousands of conditions behind each other: more levels than fit on the stack of whoever writes them,
// or of the engine that reads them.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decompile } from '../src/decompile.js';
import { explain } from '../src/explain.js';
import { textOfBlocks } from '../src/flat-text.js';
import { lift } from '../src/lift.js';
import { structure } from '../src/structure.js';
import { run, skip } from './hook.js';

const MANY = 3000;
const OUT = { stop: 'exit' };
// Where the n-th block goes when its condition holds, and when it does not
const SHAPES = {
  'each can leave': () => [OUT, null],
  'each can go to one common end': () => [{ go: MANY }, null],
  'each can go on, and the others go to the end': () => [null, { go: MANY }],
  'each can be a loop': (n) => [{ go: n }, null],
};
const blocksOf = (shape, testOf, plainOf) =>
  Array.from({ length: MANY + 1 }, (_, n) => {
    const [yes, no] = shape(n).map((end) => end ?? { go: n + 1 });
    return { id: n, body: [plainOf(n)], end: n === MANY ? OUT : { test: testOf(n), yes, no } };
  });
// What the blocks do, one after the other
function followed(shape, asks) {
  let sum = 0;
  for (let n = 0; ;) {
    sum = (sum * 31 + n) % 65521;
    if (n === MANY) return sum;
    const way = shape(n)[asks(n) ? 0 : 1];
    if (way === OUT) return sum;
    n = way ? way.go : n + 1;
  }
}

for (const [name, shape] of Object.entries(SHAPES))
  test(`${MANY} conditions are code that runs: ${name}`, () => {
    const plain = (n) => `sum = (sum * 31 + ${n}) % 65521;`;
    const blocks = blocksOf(shape, (n) => ['js', `asks(${n})`, false], plain);
    const text = textOfBlocks(new Map(blocks.map((b) => [b.id, b])), 0, new Set());
    const made = new Function('asks', `let sum = 0; ${text}\nreturn sum;`);
    // A condition holds once, or never.
    for (const at of [[], [0], [7, 9], [MANY - 1], [...Array(MANY).keys()]]) {
      const asker = () => {
        const left = new Set(at);
        return (n) => left.delete(n);
      };
      assert.equal(made(asker()), followed(shape, asker()), String(at.slice(0, 3)));
    }
  });

test('ways that need a level for each condition become cases', () => {
  const over = (n) => [{ go: Math.min(MANY, n + 2) }, null];
  const tree = structure(
    blocksOf(over, (n) => ['var', `c${n}`], String),
    0,
  );
  assert.equal(tree.length, 1);
  assert.equal(tree[0].cases.length, MANY + 1);
});

test(`a program of a VM with ${MANY} conditions is decompiled`, { skip, timeout: 120_000 }, async () => {
  const program = Array.from({ length: MANY }, (_, n) => [1, n + 10, 2, n]).flat();
  const { recording, result } = await run(
    `var C=[${program},3];(function(x){var r=[x,0],p=0,on=1,a,out;while(on){switch(C[p++]){
      case 1:a=C[p++];if(r[0]===a){out=r[1];on=0}break;case 2:r[1]=r[1]+C[p++];break;case 3:out=r[1];on=0}}return out})(5)`,
    true,
    null,
    ['--steps'],
  );
  const lifted = lift(recording.records);
  const { code, params } = decompile(lifted, explain(lifted), { run: 0 });
  const made = new Function('stopped', `return ${code}`)(() => 'never went there');
  assert.equal(String(made(...params.map((p) => p.value))), result);
});
