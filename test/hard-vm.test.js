// The whole way on a VM with the habits of real protections: a key that rolls, functions of its own, caught errors.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hard } from '../bench/hard-vm.js';
import { decompile } from '../src/decompile.js';
import { explain } from '../src/explain.js';
import { lift } from '../src/lift.js';
import { opcodeTable } from '../src/operands.js';
import { text } from '../src/formula.js';
import { run, skip } from './hook.js';

const SEEN = { name: 'chrome', list: [5, 9, 1000] };
const UNSEEN = [
  { name: 'x', list: [] },
  { name: 'a longer name, with é and 漢', list: [-1, 2 ** 31, 7, 7, 0, 123456789] },
  { name: '', list: [1] },
];
const host = (input) => ({ ...input, tag: () => `t${input.name.length}` });
const stopped = (why) => assert.fail(why);

for (const seed of [3, 4, 10]) {
  test(
    `a VM with a rolling key, functions and caught errors becomes readable code, seed ${seed}`,
    { skip },
    async () => {
      const { source, expected, opcode } = hard(seed);
      const { recording, result } = await run(source(SEEN), true, null, ['--steps=all']);
      assert.equal(result, String(expected(SEEN)));
      const lifted = lift(recording.records);
      const explained = explain(lifted);
      assert.deepEqual(
        [...explained.opcodes.values()].filter((o) => !o.explained).map((o) => o.opcode),
        [],
      );

      // The key is found and is no part of what an opcode does.
      assert.equal(explained.operands.keys.size, 1);
      const [key] = explained.operands.keys;
      const table = new Map(opcodeTable(explained).map((o) => [o.opcode, o]));
      for (const o of table.values()) {
        for (const w of o.ways) for (const e of w.effects) assert.ok(!text(e.f).includes(key), text(e.f));
      }
      assert.equal(table.get(opcode.GET).ways.length, 1);
      assert.equal(table.get(opcode.MATH).ways.length, 3);

      const { code, functions, params } = decompile(lifted, explained);
      assert.equal(functions, 1);
      assert.equal(params.length, 1);
      assert.match(code, /0x1000193/);
      assert.match(code, /0x5bd1e995/);
      assert.match(code, /\.charCodeAt\(/);
      assert.match(code, /catch/);
      assert.ok(code.split('\n').length < 40, code);
      const program = new Function('stopped', `return ${code}`)(stopped);
      for (const input of [SEEN, ...UNSEEN]) assert.equal(program(host(input)), expected(input), JSON.stringify(input));
    },
  );
}
