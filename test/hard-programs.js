// Ordinary functions put into VMs that get harder: merged opcodes, junk code, a VM inside a VM. The code that comes out
// has to give what the function gives, also for arguments that were never recorded. Each kind has a test file of its
// own, test/hard-programs-*.test.js, so that they can run beside each other.
import assert from 'node:assert/strict';
import { compile } from '../bench/compile.js';
import { programs } from '../bench/programs.js';
import { programOf, Ref, vmOf } from './analysis.js';
import { run } from './hook.js';

// `other`: a script of the same VM with other input, which tells its constants from its inputs.
export async function codeOf(source, other) {
  const { recording, result } = await run(source, true, null, ['--steps']);
  const found = await vmOf(recording.records, { which: 1, runScript: null });
  const second = other ? (await run(other, true, null, ['--steps'])).recording.records : null;
  const { score } = found.about;
  assert.equal(score.explained, score.opcodes);
  return { result, found, made: programOf(found, 1, second) };
}
// Which argument a parameter is: lists by the order they are used in, everything else by its value.
export function check({ made, name, vm, options }) {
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

export async function comesBack(options) {
  for (const name of Object.keys(programs)) {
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
}
