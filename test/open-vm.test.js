// A VM that the core lifted and keeps open. What it says of each step is compared with what the same VM writes down of
// itself while it runs. It runs as WASM, as in C1.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OpenTrace } from '../src/open-vm.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip as noCore } from './built-core.js';
import { skip as noHook } from './hook.js';

const options = { skip: noHook || noCore, timeout: 300_000 };
const trace = async (script) => (await traceOf(script))[0];
const choose = async (source, how) => new OpenTrace(await trace(source)).choose({ runScript: resultOf, ...how });

// `1000 < x` goes another way than the recording did.
const PROGRAM = [0, 1000, 1, 4, 5, 12, 1, 0, 3, 3, 6, 6, 1, 0, 9, 2, 6];
const SQUARE = [1, 1, 3, 0, 9, 2, 6]; // x * x + 9
const stackVm = (program, { seen = '' } = {}) => `var t = (function (c, x) { var s = [], p = 0, H = [
  () => s.push(c[p++]), () => s.push(x), () => s.push(s.pop() + s.pop()), () => s.push(s.pop() * s.pop()),
  () => s.push(s.pop() < s.pop() ? 1 : 0), () => { const to = c[p++]; if (s.pop()) p = to; }, () => { p = -1; }];
  while (p >= 0) {${seen} H[c[p++]](); } return s.pop();
})([${program}], 7); t`;
/** What the VM holds before each step, by itself */
const heldIn = (program) => {
  const seen = [];
  new Function('seen', stackVm(program, { seen: 'seen.push([p, c[p], [...s]]);' }))(seen);
  return seen;
};
const valueOf = (step, name) => step.values.find((value) => value.name === name);

test('it says what the VM held at each step', options, async () => {
  for (const program of [PROGRAM, SQUARE]) {
    const vm = await choose(stackVm(program));
    const held = heldIn(program);
    assert.equal(vm.ask('meta').steps, held.length);
    held.forEach(([address, opcode, stack], n) => {
      const step = vm.ask('step', n);
      assert.deepEqual([step.address, step.opcode], [address, opcode]);
      assert.equal(valueOf(step, 'position').value, String(address));
      const { length, cells } = valueOf(step, 'stack');
      assert.equal(length, stack.length);
      assert.deepEqual(
        cells.map(({ key, value }) => [Number(key), Number(value)]),
        stack.map((value, key) => [key, value]),
      );
    });
  }
});
test('a person says what a value is', options, async () => {
  const vm = await choose(stackVm(PROGRAM));
  const roles = () => vm.ask('meta').roles.map(({ slot, role, sure }) => [slot, role, sure]);
  const before = roles();
  const [slot] = before.find(([, role]) => role === 'unknown');
  vm.ask('says', [[slot, 'registers']]);
  const others = (all) => all.filter(([one]) => one !== slot);
  const [, role] = roles().find(([one]) => one === slot);
  assert.equal(role, 'registers');
  assert.deepEqual(others(roles()), others(before));
  assert.ok(
    vm
      .ask('meta')
      .roles.find((one) => one.slot === slot)
      .name.startsWith('registers'),
  );
  assert.throws(() => vm.ask('nothing like it'), /nobody knows nothing like it/);
});
test('it says what it is made of, for whoever knows what it should be', options, async () => {
  const vm = await choose(stackVm(PROGRAM));
  const { steps, opcodes, listing, params } = vm.inside(1);
  const held = heldIn(PROGRAM);
  const ran = new Set(held.map(([, opcode]) => opcode));
  assert.deepEqual(
    steps.map(([pc, opcode]) => [pc, opcode]),
    held.map(([pc, opcode]) => [pc, opcode]),
  );
  assert.equal(opcodes, ran.size);
  assert.equal(listing.length, vm.rows(1).length);
  assert.equal(params.length, vm.code(1).params.length);
  assert.deepEqual(vm.formulas.map(([opcode]) => Number(opcode)).sort(), [...ran].sort());
});
test('a person opens one place', options, async () => {
  const { about } = await choose(stackVm(PROGRAM), { which: 1 });
  assert.equal(about.dispatch.number, 1);
  assert.equal(about.reading.candidates.length, 1);
  await assert.rejects(choose(stackVm(PROGRAM), { which: 9 }), /There is no dispatcher 9/);
});

// Behind each comparison stands an instruction that runs nowhere else, and then the next comparison.
const DEEP = `function g(x) { const regs = [x], c = [1, 3, 2, 1, 4, 2, 3, 1, 5, 2, 1, 8, 3, 5, 100, 16, 4, 7, 1, 2, 5, 1000,
    23, 4, 8, 2, 1, 6, 5, 9000, 32, 4, 9, 2, 4]; let p = 0, h = 7;
  while (true) switch (c[p++]) { case 1: h = Math.imul(h, 31) + c[p++] | 0; break; case 2: h = h ^ regs[0]; break;
    case 3: h = h * 3 | 0; break; case 4: return h;
    case 5: { const k = c[p++], t = c[p++]; if (regs[0] > k) p = t + 1; break; }
    case 7: h = h * 5 | 0; break; case 8: h = h - regs[0] | 0; break; case 9: h = h << 2; break; } }`;
test('the ways of more inputs', options, async () => {
  const vm = await choose(`${DEEP}\ng(9)`);
  assert.ok(vm.about.reading.trial.left > 0);
  let traces = 0;
  const wide = await vm.widened((script) => (traces++, trace(script)));
  const { inputs, runs, reading, score } = wide.about;
  assert.equal(reading.state, 'checked');
  assert.equal(reading.trial.left, 0, 'there is a way left that nobody recorded');
  assert.equal(reading.trial.same, reading.trial.tried);
  assert.ok(traces <= inputs, `${traces} traces for ${inputs} inputs`);
  assert.equal(runs.length, inputs + 1);
  assert.equal(score.stepsExplained, score.steps);
  // Each run gave what the script gives for its input.
  const g = new Function(`${DEEP}; return g;`)();
  const given = runs.map(({ first }) => {
    const [x] = wide.ask('step', first).values.find((value) => value.role === 'unknown').cells;
    return Number(x.value);
  });
  assert.equal(given[0], 9);
  assert.equal(new Set(given).size, runs.length);
  assert.ok(given.some((x) => x > 9000), given.join()); // prettier-ignore
  assert.deepEqual(
    runs.map(({ gave }) => gave),
    given.map((x) => String(g(x))),
  );
});
test('it says why there are no more ways', options, async () => {
  const vm = await choose(stackVm(SQUARE));
  const { about } = await vm.widened(() => assert.fail('there is nothing to record'));
  assert.equal(about.notWider, 'no other input led it anywhere else');
  assert.equal(about.dispatch.number, 1);
});
// A script runs in a function for more inputs, and then `t` is a variable that the VM leaves its result in.
test('the ways of more inputs for a script with variables of its own', options, async () => {
  const vm = await choose(stackVm(PROGRAM));
  assert.ok(vm.about.reading.trial.left > 0);
  const { about } = await vm.widened(trace);
  assert.equal(about.inputs, 1, about.notWider);
  assert.equal(about.reading.state, 'checked');
  const { tried, same } = about.reading.trial;
  assert.equal(same, tried);
});
