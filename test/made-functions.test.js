// Functions that a handler makes with its own variables and hands to a function of the language, as in
// `x.filter((one) => one > y)`: what they do depends on the list, so the call has to stay in the code with all of them.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { traceOf } from '../src/step-traces.js';
import { programOf, unrunVm } from './analysis.js';
import { skip } from './hook.js';
import { REST, RIGHT } from './made-bodies.js';
import { answer, KINDS, read, runs } from './one-instruction.js';

const INPUTS = [
  [[5, 12, 7, 30], 6, 11],
  [[1, 2, 3], 2, 0],
  [[40, 3, 9, 9, 21, 2], 9, 20],
  [[8], 7, 9],
];
for (const [kind, scriptOf] of Object.entries(KINDS))
  for (const [name, body] of Object.entries(RIGHT))
    test(`${kind}: ${name}`, { skip }, async () => {
      const source = scriptOf(body, '');
      const reading = await read(source, INPUTS[0]);
      assert.ok(reading.made, 'no program was found');
      for (const inputs of INPUTS)
        assert.equal(runs(reading, inputs, INPUTS[0]), answer(source, inputs), reading.made.code);
      assert.match(reading.state, /^(checked|fits)$/, reading.made.code);
    });

for (const [kind, scriptOf] of Object.entries(KINDS))
  for (const [name, [body, own = '']] of Object.entries(REST))
    test(`${kind}, never wrong: ${name}`, { skip }, async () => {
      const source = scriptOf(body, own);
      const reading = await read(source, INPUTS[0]);
      const { made, state } = reading;
      if (!made || !/^(checked|fits)$/.test(state)) return;
      for (const inputs of INPUTS) {
        let gave;
        try {
          gave = runs(reading, inputs, INPUTS[0]);
        } catch (e) {
          if (e.isStop || /stopped/.test(e.message)) continue;
          throw e;
        }
        assert.equal(gave, answer(source, inputs), made.code);
      }
    });

// Functions in front of the VM that only one of the inputs calls: V8 has other numbers for all behind them.
for (const [kind, scriptOf] of Object.entries(KINDS))
  for (const [name, inputs] of Object.entries({ fewer: [9, 1], more: [1, 9] }))
    test(`${kind}: another input that calls ${name} functions before`, { skip }, async () => {
      const source = `((x, y, z) => { const a = () => 1, b = () => 2, c = () => 3; if (z > 5) { a(); b(); c(); }
        return ${scriptOf('r[t] = x.filter((one) => one > y);', '')}(x, y, z); })`;
      const [[first], [second]] = [
        await traceOf(`${source}([5, 12, 7, 30], 6, ${inputs[0]})`),
        await traceOf(`${source}([5, 12, 7, 30], 6, ${inputs[1]})`),
      ];
      const vm = await unrunVm(first);
      const { code, params } = programOf(vm);
      assert.match(code, /\.filter\(/);
      const both = programOf(vm, 1, second);
      assert.deepEqual([both.code, both.params.length], [code, params.length]);
    });
