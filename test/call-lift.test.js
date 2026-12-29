// VMs whose next opcode is put together bit by bit are lifted from the call that runs the handlers. Each VM of
// test/bit-vms.js has one property of its own that hides the opcode.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { dispatchFrom, doingLikeOne } from '../src/call-sites.js';
import { decompile } from '../src/decompile.js';
import { explain } from '../src/explain.js';
import { lift } from '../src/lift.js';
import { scriptOf } from '../src/peel.js';
import { resultOf } from '../src/run-script.js';
import { codesOf, stepsOf } from '../src/shadow.js';
import { StepCheck } from '../src/step-check.js';
import { traceOf } from '../src/step-traces.js';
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
    const choice = await chooseVm(records, resultOf);
    // The program of `macro` takes two functions of the interpreter, so it cannot be tried with other inputs.
    assert.equal(readingOf(choice).state, kind === 'macro' ? 'fits' : 'checked');
    // Some are also found by the number that picks the handler. Here it is about the call.
    const place = doingLikeOne(records).find((site) => site.position);
    const lifted = lift(records, { dispatch: dispatchFrom(place, records) });
    const explained = explain(lifted);
    assert.equal(explained.score.stepsExplained, lifted.steps.length);
    const { source, unknown } = scriptOf(decompile(lifted, explained), lifted.globals);
    assert.deepEqual(unknown, []);
    for (let k = 1; k < 25; k++) {
      const most = k % 2 ? 256 : 1e6;
      const input = RECORDED.map((_, n) => (k * 7919 * (n + 1) + n * 104729 * k) % most);
      assert.equal(run(withInput(source, input)), run(script(input)), `${kind} with ${input}`);
    }
  });
}

test('a part of a long trace is lifted from what is known where it begins', { skip }, async () => {
  const input = JSON.stringify(RECORDED);
  const alone = bitVm('plain')(RECORDED).slice(0, -`(${input})`.length);
  const [records] = await traceOf(`const vm = ${alone}; vm([2, 2, 9, 1, 0, 0, 5, 1, 1]); vm(${input})`);
  const place = doingLikeOne(records).find((site) => site.position);
  // The function around the loop: it also makes the object that holds the position.
  const [vm] = [...codesOf(records).values()].filter((code) => code.start > 0).sort((a, b) => a.start - b.start);
  const begins = [];
  const check = new StepCheck(records, stepsOf(records), {
    open(stretch, f) {
      if (f.program.code.number === vm.number && !f.isSeen) begins.push({ stretch, step: check.steps });
      f.isSeen = true;
    },
  });
  check.run();
  assert.equal(begins.length, 2);
  const dispatch = dispatchFrom(place, records);
  const whole = lift(records, { dispatch });
  const part = lift(records, { dispatch, part: { state: check.stateAt(begins.at(-1).stretch), steps: 1e6 } });
  const last = whole.steps.filter((s) => s.run === whole.runs.length - 1);
  assert.ok(last.length < whole.steps.length);
  const seen = ({ pc, stretches }) => [pc, ...stretches.map((x) => [x.at, x.effects.map((e) => e.v?.id ?? e.v)])];
  assert.deepEqual(part.steps.map(seen), last.map(seen));
  assert.equal(explain(part).score.stepsExplained, part.steps.length);
});
