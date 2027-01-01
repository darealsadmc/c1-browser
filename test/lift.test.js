import assert from 'node:assert/strict';
import { test } from 'node:test';
import { yes } from '../bench/lookalikes.js';
import { generate } from '../bench/vm.js';
import { programOf, unrunVm } from './analysis.js';
import { run, skip } from './hook.js';

const INPUT = [9, 14, 3, 27];
const read = async (source) => {
  const { recording, result } = await run(source, true, null, ['--steps']);
  return { vm: await unrunVm(recording.records), result };
};
const isWhole = ({ about: { score } }) => score.explained === score.opcodes && score.stepsExplained === score.steps;
const waysOf = (vm, opcode) => vm.opcodes(1, null, opcode)[0].ways;
// That its formulas hold for other inputs as well is tried in test/decompile.test.js, with the code made of them.
for (const [name, make] of Object.entries(yes)) {
  test(`every opcode gets a formula: ${name}`, { skip }, async () => {
    const { vm } = await read(make(INPUT));
    assert.ok(isWhole(vm), JSON.stringify(vm.about.score));
  });
}

for (const dispatch of ['table', 'switch', 'jump']) {
  for (const seed of [1, 7, 23]) {
    test(
      `the test VM is explained whole, with code that unlocks itself: ${dispatch}, seed ${seed}`,
      { skip },
      async () => {
        const { vm } = await read(`${generate({ seed, dispatch, worker: false }).script};solve([102,114,49])`);
        assert.ok(isWhole(vm), JSON.stringify(vm.about.score));
        assert.equal(vm.runs, 2);
      },
    );
  }
}

test('two operands that name the same register do not hide the general formula', { skip }, async () => {
  // 1 a b: r[a] = r[a] + r[b]. The first time a and b are the same.
  const source = `var C=[1,0,0,1,0,1,2,2,1,1,0,2,1,1,1,1,0,1,2,1,0,1,1,0,3];function go(){var r=[5,3,2],p=0,on=1,x;var H=[0,function(){x=C[p++];r[x]=r[x]+r[C[p++]]|0},function(){x=C[p++];r[x]=r[x]^r[C[p++]]},function(){on=0}];while(on)H[C[p++]]();return r[0]*100+r[1]}go()`;
  const { vm, result } = await read(source);
  assert.ok(isWhole(vm));
  const [way, ...others] = waysOf(vm, 1);
  assert.deepEqual(others, []);
  assert.match(way, /^6x (\w+)\[a\] = \1\[a\] \+ \1\[b\] \| 0; -> pc\+3$/);
  const { code, params } = programOf(vm);
  assert.equal(
    String(new Function(`return ${code}`)()(...params.map(({ value }) => value ?? [5, 3, 2]))),
    result,
    code,
  );
});

test('what the browser answers is named, and never made up', { skip }, async () => {
  const source = `var C=[1,2,1,2,1,2,1,2,3];function go(){var r=[5,3],p=0,on=1;var H=[0,function(){r[0]=r[0]+r[1]|0},function(){r[1]=Date.now()%7},function(){on=0}];while(on)H[C[p++]]();return r[0]}go()`;
  const { vm } = await read(source);
  assert.match(waysOf(vm, 2)[0], /^4x r1 = s\d+\.Date\.now\(\) % 7; -> pc\+1$/);
  assert.match(programOf(vm).code, /= Date\.now\(\);/);
});

// One opcode that does two things: r[a] = k; r[c] = r[b] + 1. Whether b names a decides what the second one reads.
const merged = (program) =>
  `var C=[${program}];function go(){var r=[5,3,2,8],p=0,on=1,a,b;var H=[0,function(){a=C[p++];r[a]=C[p++];b=C[p++];r[b]=r[C[p++]]+1},function(){a=C[p++];r[a]=r[C[p++]]^r[C[p++]]},0,function(){on=0}];while(on)H[C[p++]]();return r.join()}go()`;

test('a merged opcode is explained both when its operands meet and when they do not', { skip }, async () => {
  const program = [1, 0, 5, 2, 1, 2, 3, 0, 2, 1, 1, 7, 3, 1, 2, 0, 1, 3, 1, 2, 9, 1, 2, 2, 1, 2, 0, 1, 3, 3, 0, 2, 4];
  const { vm, result } = await read(merged(program));
  assert.ok(isWhole(vm), JSON.stringify(vm.about.score));
  const ways = waysOf(vm, 1);
  assert.equal(ways.length, 2);
  assert.match(ways[0], /^2x when !\(d === a\): mem\[a\] = b; mem\[c\] = mem\[d\] \+ 1;/);
  assert.match(ways[1], /^2x when d === a: mem\[a\] = b; /);
  // The list the program returns changes while it runs, so what is made of it is no constant.
  const { code } = programOf(vm);
  assert.match(code, /return mem\.join\(\)/);
  assert.equal(new Function(`return ${code}`)()([5, 3, 2, 8]), result);
});

test('an opcode that was only seen with operands apart does not claim to know the other case', { skip }, async () => {
  const { vm } = await read(merged([1, 0, 5, 2, 1, 2, 3, 0, 2, 2, 0, 1, 3, 1, 1, 7, 3, 2, 2, 1, 2, 0, 4]));
  const [way, ...others] = waysOf(vm, 1);
  assert.deepEqual(others, []);
  assert.match(way, /^2x mem\[a\] = b; mem\[c\] = mem\[d\] \+ 1; -> pc\+5 \(only seen with .+\)$/);
});
