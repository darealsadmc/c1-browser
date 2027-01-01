// VMs whose next opcode is put together bit by bit are lifted from the call that runs the handlers. Each VM of
// test/bit-vms.js has one property of its own that hides the opcode.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OpenTrace } from '../src/open-vm.js';
import { traceOf } from '../src/step-traces.js';
import { askedOf, vmOf } from './analysis.js';
import { BIT_VMS, bitVm } from './bit-vms.js';
import { skip } from './hook.js';

const RECORDED = [3, 7, 1, 9, 4, 12, 5, 8, 2];
const run = (source) => (0, eval)(source); // Our own code, see test/bit-vms.js
// The made program writes the input down entry by entry.
function withInput(source, input) {
  const names = new Set(source.match(/^\w+(?=\[8\] = 2;$)/gm));
  const line = (name, n, v) => `\n${name}[${n}] = ${v};`;
  const name = [...names].find((o) => RECORDED.every((v, n) => source.includes(line(o, n, v))));
  assert.ok(name, 'the input stands in the program');
  return RECORDED.reduce((text, v, n) => text.replace(line(name, n, v), line(name, n, input[n])), source);
}

for (const kind of BIT_VMS) {
  test(`a VM that reads bits is lifted from its call: ${kind}`, { skip, todo: kind === 'frames' }, async () => {
    const script = bitVm(kind);
    const [records] = await traceOf(script(RECORDED));
    const found = await vmOf(records);
    // The program of `macro` takes two functions of the interpreter, so it cannot be tried with other inputs.
    assert.equal(found.reading.state, kind === 'macro' ? 'fits' : 'checked');
    // Some are also found by the number that picks the handler. Here it is about the call.
    const trace = new OpenTrace(records);
    let places = 0;
    while (trace.place(places + 1)) places++;
    const which = places + 1 + askedOf(records, 'call sites').findIndex((site) => site.position);
    const vm = await vmOf(records, { which, runScript: null });
    assert.equal(vm.about.score.stepsExplained, vm.about.score.steps);
    const { source, unknown } = vm.script(1);
    assert.deepEqual(unknown, []);
    for (let k = 1; k < 25; k++) {
      const most = k % 2 ? 256 : 1e6;
      const input = RECORDED.map((_, n) => (k * 7919 * (n + 1) + n * 104729 * k) % most);
      assert.equal(run(withInput(source, input)), run(script(input)), `${kind} with ${input}`);
    }
  });
}
