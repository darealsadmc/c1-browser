// VMs that others wrote, see bench/others/README.md. Nothing in the lifter knows about them.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { explain } from '../src/explain.js';
import { lift } from '../src/lift.js';
import { opcodeTable } from '../src/operands.js';
import { text } from '../src/formula.js';
import { run, skip } from './hook.js';

const folder = new URL('../bench/others/js-virtualizer/', import.meta.url);
const read = (name) => fs.readFileSync(new URL(name, folder), 'utf8');
const call = (args) => `f(${args.map((a) => JSON.stringify(a)).join()})`;

for (const name of ['fnv', 'gcd', 'branch']) {
  test(`every opcode of a VM made by js-virtualizer is explained: ${name}`, { skip }, async () => {
    const source = read(`${name}.js`);
    const { code, inputs } = JSON.parse(read(`${name}.json`));
    const { recording, result } = await run(`${source}\n${call(inputs[0])}`, true, null, ['--steps=all']);
    assert.equal(result, String(new Function(`${code}\nreturn ${call(inputs[0])}`)()));
    const lifted = lift(recording.records);
    const explained = explain(lifted);
    const { opcodes, explained: done, steps, stepsExplained } = explained.score;
    assert.deepEqual([done, stepsExplained], [opcodes, steps]);

    // The tool names its opcodes, so what we say can be checked against what they are.
    const names = /const opNames = \[([^\]]*)\]/.exec(source)[1].split(',').map((n) => n.trim().slice(1, -1)); // prettier-ignore
    const effects = new Map(
      opcodeTable(explained).map((o) => [
        names[o.opcode],
        o.ways
          .at(-1)
          .effects.map((e) => text(e.f))
          .join(),
      ]),
    );
    const list = String.raw`\w+\.registers`;
    const expected = {
      XOR: `^${list}\\[\\w\\] \\^ ${list}\\[\\w\\]$`,
      ADD: `^${list}\\[\\w\\] \\+ ${list}\\[\\w\\]$`,
      MODULO: `^${list}\\[\\w\\] % ${list}\\[\\w\\]$`,
      LESS_THAN: `^${list}\\[\\w\\] < ${list}\\[\\w\\]$`,
      GET_PROP: `^${list}\\[\\w\\]\\[${list}\\[\\w\\]\\]$`,
      INCREMENT: `^${list}\\[\\w\\] \\+ 1$`,
      JUMP_UNCONDITIONAL: '^$',
    };
    let checked = 0;
    for (const [opcode, pattern] of Object.entries(expected)) {
      if (!effects.has(opcode)) continue;
      checked++;
      assert.match(effects.get(opcode), new RegExp(pattern), opcode);
    }
    assert.ok(checked >= 2);
  });
}
