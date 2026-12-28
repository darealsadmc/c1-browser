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
