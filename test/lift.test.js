import assert from 'node:assert/strict';
import { test } from 'node:test';
import { yes } from '../bench/lookalikes.js';
import { generate } from '../bench/vm.js';
import { decompile } from '../src/decompile.js';
import { explain, Machine, spoken } from '../src/explain.js';
import { text } from '../src/formula.js';
import { lift } from '../src/lift.js';
import { run, skip } from './hook.js';

const INPUT = [9, 14, 3, 27];
const lifted = async (source) => {
  const { recording, result } = await run(source, true, null, ['--steps']);
  const vm = lift(recording.records);
  return { vm, explained: vm && explain(vm), result };
};
const allOf = ({ score }) => score.explained === score.opcodes && score.stepsExplained === score.steps;
// Puts another input where the run had its own.
function give(machine, input) {
  const { cells } = machine.memory;
  const [holder] = [...cells]
    .map(([place]) => /^(\d+)\.0$/.exec(place)?.[1])
    .filter((id) => id && INPUT.slice(0, 2).every((v, n) => cells.get(`${id}.${n}`) === v));
  assert.ok(holder, 'the input was not found in the memory of the VM');
  input.forEach((v, n) => cells.set(`${holder}.${n}`, v));
}

for (const [name, make] of Object.entries(yes)) {
  test(`every opcode gets a formula that also holds for other inputs: ${name}`, { skip }, async () => {
    const { vm, explained, result } = await lifted(make(INPUT));
    assert.ok(allOf(explained), JSON.stringify(explained.score));
    assert.equal(String(new Machine(vm, explained).run().returns), result);
    for (const input of [
      [1, 2, 3, 4],
      [200, 7, 91, 15],
      [0, 0, 5, 1],
    ]) {
      const machine = new Machine(vm, explained);
      give(machine, input);
      const said = machine.run();
      const real = (await run(make(input))).result;
      // It may say that it does not know, for a way that the recorded run never took. It must never be wrong.
      if (said.stopped) assert.match(said.stopped, /never went this way|nothing ran|not recorded/);
      else assert.equal(String(said.returns), real);
    }
  });
}

for (const dispatch of ['table', 'switch', 'jump']) {
  for (const seed of [1, 7, 23]) {
    test(
      `the test VM is explained whole, with code that unlocks itself: ${dispatch}, seed ${seed}`,
      { skip },
      async () => {
        const { vm, explained } = await lifted(
          `${generate({ seed, dispatch, worker: false }).script};solve([102,114,49])`,
        );
        assert.ok(allOf(explained), JSON.stringify(explained.score));
        assert.equal(vm.runs.length, 2);
        vm.runs.forEach((_, n) => {
          const done = new Machine(vm, explained, n).run();
          assert.equal(done.stopped, undefined);
          assert.equal(done.steps, vm.steps.filter((s) => s.run === n).length);
        });
      },
    );
  }
}

test('two operands that name the same register do not hide the general formula', { skip }, async () => {
  // 1 a b: r[a] = r[a] + r[b]. The first time a and b are the same.
  const source = `var C=[1,0,0,1,0,1,2,2,1,1,0,2,1,1,1,1,0,1,2,1,0,1,1,0,3];function go(){var r=[5,3,2],p=0,on=1,x;var H=[0,function(){x=C[p++];r[x]=r[x]+r[C[p++]]|0},function(){x=C[p++];r[x]=r[x]^r[C[p++]]},function(){on=0}];while(on)H[C[p++]]();return r[0]*100+r[1]}go()`;
  const { vm, explained, result } = await lifted(source);
  assert.ok(allOf(explained));
  const [way] = explained.opcodes.get(1).blocks.get('start');
  assert.equal(way.effects.length, 1);
  const operands = new Set(text(way.effects[0].f).match(/op\d/g));
  assert.deepEqual([...operands].sort(), ['op1', 'op2']);
  assert.equal(String(new Machine(vm, explained).run().returns), result);
});

test('what the browser answers is named, and never made up', { skip }, async () => {
  const source = `var C=[1,2,1,2,1,2,1,2,3];function go(){var r=[5,3],p=0,on=1;var H=[0,function(){r[0]=r[0]+r[1]|0},function(){r[1]=Date.now()%7},function(){on=0}];while(on)H[C[p++]]();return r[0]}go()`;
  const { vm, explained } = await lifted(source);
  const [way] = explained.opcodes.get(2).blocks.get('start');
  assert.equal(way.calls[0].f[1], 'now');
  assert.equal(text(way.effects[0].f), 'result0 % 7');
  assert.match(new Machine(vm, explained).run().stopped, /not recorded/);
});

// One opcode that does two things: r[a] = k; r[c] = r[b] + 1. Whether b names a decides what the second one reads.
const merged = (program) =>
  `var C=[${program}];function go(){var r=[5,3,2,8],p=0,on=1,a,b;var H=[0,function(){a=C[p++];r[a]=C[p++];b=C[p++];r[b]=r[C[p++]]+1},function(){a=C[p++];r[a]=r[C[p++]]^r[C[p++]]},0,function(){on=0}];while(on)H[C[p++]]();return r.join()}go()`;

test('a merged opcode is explained both when its operands meet and when they do not', { skip }, async () => {
  const program = [1, 0, 5, 2, 1, 2, 3, 0, 2, 1, 1, 7, 3, 1, 2, 0, 1, 3, 1, 2, 9, 1, 2, 2, 1, 2, 0, 1, 3, 3, 0, 2, 4];
  const { vm, explained, result } = await lifted(merged(program));
  assert.ok(allOf(explained), JSON.stringify(explained.score));
  const ways = explained.opcodes.get(1).blocks.get('start');
  assert.deepEqual(ways.map((w) => w.conditions.map(spoken)), [['op4 !== op1'], ['op4 === op1']]); // prettier-ignore
  assert.deepEqual(ways.map((w) => text(w.effects[1].f)), ['s1.2[op4] + 1', 'op2 + 1']); // prettier-ignore
  // The list the program returns changes while it runs, so what is made of it is no constant.
  const { code } = decompile(vm, explained);
  assert.match(code, /return mem\.join\(\)/);
  assert.equal(new Function(`return ${code}`)()([5, 3, 2, 8]), result);
});

test('an opcode that was only seen with operands apart does not claim to know the other case', { skip }, async () => {
  const { vm, explained } = await lifted(merged([1, 0, 5, 2, 1, 2, 3, 0, 2, 2, 0, 1, 3, 1, 1, 7, 3, 2, 2, 1, 2, 0, 4]));
  const [way] = explained.opcodes.get(1).blocks.get('start');
  assert.deepEqual(way.assumes.map(spoken), ['op4 !== op1']);
  const machine = new Machine(vm, explained);
  const [program] = [...machine.memory.cells.keys()].filter((k) => machine.memory.cells.get(k) === 7);
  machine.memory.cells.set(
    program.replace(/\d+$/, (n) => Number(n) + 2),
    1,
  ); // The second one now reads what it wrote.
  assert.equal(machine.run().stopped, 'opcode 1 was never seen without op4 !== op1');
});
