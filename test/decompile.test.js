import assert from 'node:assert/strict';
import { test } from 'node:test';
import { yes } from '../bench/lookalikes.js';
import { generate } from '../bench/vm.js';
import { decompile } from '../src/decompile.js';
import { explain } from '../src/explain.js';
import { lift } from '../src/lift.js';
import { Ref } from '../src/shadow.js';
import { run, skip } from './hook.js';

const INPUT = [9, 14, 3, 27];
const NEVER = 'never went there';
async function decompiled(source) {
  const { recording, result } = await run(source, true, null, ['--steps']);
  const vm = lift(recording.records);
  const explained = explain(vm);
  return { result, runs: vm.runs.map((_, n) => decompile(vm, explained, { run: n })) };
}
// Runs the code we made, from what was in memory when the VM started. Only for the programs of this test.
function call({ code, params, initial }, input) {
  const arrays = params.map(({ value }) => {
    if (!(value instanceof Ref)) return value;
    const cells = [...initial.cells].map(([place, v]) => [/^(\d+)\.(.+)$/.exec(place), v]);
    const own = cells.filter(([at]) => at?.[1] === String(value.id));
    const array = [];
    for (const [[, , key], v] of own) if (/^\d+$/.test(key)) array[key] = v;
    const isInput = input && INPUT.slice(0, 2).every((v, n) => array[n] === v);
    return isInput ? [...input] : value.about === 'u8' ? Uint8Array.from(array) : array;
  });
  const stopped = () => NEVER;
  return new Function('stopped', `return ${code}`)(stopped)(...arrays);
}

for (const [name, make] of Object.entries(yes)) {
  test(`the code we make from a VM gives what the VM gives: ${name}`, { skip }, async () => {
    const { result, runs } = await decompiled(make(INPUT));
    assert.equal(String(call(runs[0])), result);
    for (const input of [
      [1, 2, 3, 4],
      [200, 7, 91, 15],
      [3, 40, 5, 1],
    ]) {
      const said = call(runs[0], input);
      if (said !== NEVER) assert.equal(String(said), (await run(make(input))).result);
    }
  });
}

for (const dispatch of ['table', 'switch', 'jump']) {
  test(`the test VM is decompiled, its stages one by one: ${dispatch}`, { skip }, async () => {
    const { result, runs } = await decompiled(
      `${generate({ seed: 7, dispatch, worker: false }).script};solve([102,114,49])`,
    );
    assert.equal(runs.length, 2);
    assert.equal(String(call(runs[1])), result);
    // The constants of the two hashes it computes, and no trace of the interpreter.
    assert.match(runs[0].code, /0x811c9dc5/);
    assert.match(runs[0].code, /0x1000193/);
    assert.match(runs[1].code, /0x5bd1e995/);
    assert.doesNotMatch(runs[0].code + runs[1].code, /stopped|switch/);
    assert.equal(runs[1].listing.filter((r) => r.at === 'start').length > 10, true);
  });
}

// Registers in a list; opcodes 3 to 9 make and use objects. Opcode 7 makes [7, 8], whose content no recording holds.
const objects = (program) =>
  `var C=[${program}];function go(q){var r=[q,3,2,8],p=0,on=1,a;var H=[0,function(){a=C[p++];r[a]=C[p++]},function(){a=C[p++];r[a]=r[C[p++]]+r[C[p++]]},function(){a=C[p++];r[a]=[r[0],r[1]]},function(){on=0},function(){r[C[p++]]=new Date(r[C[p++]])},function(){a=C[p++];r[a]=r[C[p++]].getTime()},function(){r[C[p++]]=[7,8]},function(){a=C[p++];r[a]=r[C[p++]][C[p++]]},function(){a=C[p++];r[a]={};r[a].x=r[C[p++]]}];while(on)H[C[p++]]();return r[0]*100+r[1]*10+r[2]}`;

const agrees = (code, program, inputs) => {
  const vm = new Function(`return ${code}`)();
  const script = new Function('input', `${program}return go(input)`);
  for (const input of inputs) assert.equal(vm(input), script(input), `for ${input}`);
};
test('objects that a program makes are made in the code as well', { skip }, async () => {
  // The last one is r2 = [r0, r1], and that list is a part of the result.
  const program = objects([1, 1, 3, 2, 0, 0, 1, 1, 1, 5, 2, 0, 0, 1, 2, 1, 0, 1, 2, 0, 1, 1, 3, 2, 4]);
  const { runs } = await decompiled(`${program}go(4)`);
  const [{ code }] = runs;
  assert.match(code, /\[\]|\[r0, /);
  agrees(code, program, [4, 0, 17, 1e6, NaN]);
});

test('an object that nothing looks at is left out, and what was read out of it stays', { skip }, async () => {
  const program = objects([1, 1, 3, 2, 0, 0, 1, 5, 3, 0, 6, 1, 3, 3, 2, 8, 2, 2, 1, 9, 3, 0, 2, 2, 1, 0, 4]);
  const { runs } = await decompiled(`${program}go(4)`);
  const [{ code }] = runs;
  assert.match(code, /new Date\(r0\)/);
  assert.doesNotMatch(code, /\[\]|\{\}|\.x/);
  agrees(code, program, [4, 0, 17, 1e6, -3e9, 1e300, NaN, '7', null]);
});

test('an instruction that is not explained stands in the code, and nothing around it is lost', { skip }, async () => {
  const { runs } = await decompiled(`${objects([1, 1, 3, 2, 0, 0, 1, 7, 3, 2, 2, 1, 0, 1, 3, 9, 2, 2, 2, 3, 4])}go(4)`);
  const [{ code, listing }] = runs;
  const lines = code.split('\n').map((l) => l.trim());
  const at = lines.indexOf('unexplained(7, 7);');
  assert.ok(at > 0, code);
  // It could read or change every register, so what was in them is written down before and read again after.
  assert.ok(lines.slice(0, at).includes('r1 = 3;') && lines.slice(0, at).includes('r0 += 3;'), code);
  assert.match(lines.slice(at).join(' '), /r1 \+ r0/);
  assert.equal(listing.find((r) => r.pc === 7).explained, false);
});
