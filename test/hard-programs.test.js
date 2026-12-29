// Ordinary functions put into VMs that get harder: merged opcodes, junk code, a VM inside a VM. The code that comes out
// has to give what the function gives, also for arguments that were never recorded.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compile } from '../bench/compile.js';
import { programs } from '../bench/programs.js';
import { decompile } from '../src/decompile.js';
import { explain } from '../src/explain.js';
import { lift } from '../src/lift.js';
import { scriptOf } from '../src/peel.js';
import { Ref } from '../src/shadow.js';
import { run, skip } from './hook.js';

// `other`: a script of the same VM with other input, which tells its constants from its inputs.
async function codeOf(source, other) {
  const { recording, result } = await run(source, true, null, ['--steps']);
  const lifted = lift(recording.records);
  const explained = explain(lifted);
  const second = other && (await run(other, true, null, ['--steps'])).recording.records;
  const others = other ? [lift(second, { like: lifted })] : [];
  assert.equal(explained.score.explained, explained.score.opcodes);
  return { result, made: decompile(lifted, explained, { others }), globals: lifted.globals };
}
// Which argument a parameter is: lists by the order they are used in, everything else by its value.
function check({ made, name, vm, options }) {
  const { seen, unseen } = programs[name];
  const program = new Function('stopped', `return ${made.code}`)((why) => assert.fail(`${why}\n${made.code}`));
  const lists = seen.filter((a) => typeof a === 'object').length;
  assert.equal(made.params.filter((p) => p.value instanceof Ref).length, lists, made.code);
  const order = made.params.map(({ name: r }) => Number(r.slice(1)));
  for (const args of [seen, ...unseen]) {
    const copy = structuredClone(args);
    assert.equal(program(...order.map((n) => copy[n])), vm.expected(args), `${name} ${JSON.stringify([options, args])}\n${made.code}`); // prettier-ignore
  }
}

const KINDS = {
  'plain opcodes': { seed: 1 },
  'merged opcodes': { seed: 2, merged: true },
  'junk code': { seed: 3, junk: true },
  'a program in a text': { seed: 5, inText: true },
  'merged opcodes and junk code': { seed: 4, merged: true, junk: true },
};
// Known not to work yet, see "Dispatcher of a program in a text" in PLAN.md.
const isOpenGap = (name, options) => options.inText && name === 'md5';
for (const [kind, options] of Object.entries(KINDS)) {
  test(`functions come back out of a VM with ${kind}`, { skip }, async () => {
    for (const name of Object.keys(programs).filter((n) => !isOpenGap(n, options))) {
      const vm = compile(programs[name].code, options);
      const { result, made } = await codeOf(
        vm.source(programs[name].seen),
        options.inText && vm.source(programs[name].unseen[0]),
      );
      assert.equal(result, String(vm.expected(programs[name].seen)));
      check({ made, name, vm, options });
      // Nothing of the junk is left: its numbers were these.
      if (options.junk) assert.doesNotMatch(made.code, /65535|stopped/, made.code);
    }
  });
}

test('a VM inside a VM comes out layer by layer', { skip }, async () => {
  for (const [name, options] of [
    ['sort', { nested: 1 }],
    ['murmur3', { nested: 1, merged: true, junk: true }],
  ]) {
    // prettier-ignore
    const vm = compile(programs[name].code, options);
    const outer = await codeOf(vm.source(programs[name].seen));
    const { source, unknown } = scriptOf(outer.made, outer.globals);
    assert.deepEqual(unknown, []);
    const inner = await codeOf(source);
    assert.equal(inner.result, String(vm.expected(programs[name].seen)));
    check({ made: inner.made, name, vm, options });
  }
});
