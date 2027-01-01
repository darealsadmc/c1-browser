// A VM that stays open in the core, src/open-vm.js beside src/candidates.js: the same scripts are run for it, and the
// same is said of it. It runs as WASM, as in C1. C1_COUNT=<n> makes so many random scripts, C1_SEED=<n> others.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { doingLikeOne } from '../src/call-sites.js';
import { chooseVm, noProgram, readingOf } from '../src/candidates.js';
import { moreWays } from '../src/more-ways.js';
import { OpenTrace } from '../src/open-vm.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { valueText } from '../src/vm-listing.js';
import { VmView } from '../src/vm-view.js';
import { skip as noCore } from './core.js';
import { skip as noHook } from './hook.js';
import { randomBeginning } from './random-beginnings.js';

const skip = noHook || noCore;
const COUNT = Number(process.env.C1_COUNT ?? 12);
const SEED = Number(process.env.C1_SEED ?? 500);

const plain = (v) => JSON.parse(JSON.stringify(v));
const randomFrom = (seed) => {
  let state = seed;
  return (n) => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return Math.floor((state / 2 ** 32) * n);
  };
};
// Each script runs once for both.
function once() {
  const known = new Map();
  return async (script, how = {}) => {
    if (!known.has(script)) {
      const own = {};
      known.set(script, [await resultOf(script, own), own.why]);
    }
    const [text, why] = known.get(script);
    if (why) how.why = why;
    return text;
  };
}
// What src/candidates.js says of the chosen one, in the form of the core
function aboutOf(choice) {
  const { chosen } = choice;
  const reading = plain(readingOf(choice));
  const { lifted, explained } = chosen;
  const placeOf = ({ kind, count, opcodes, code, site, fetch }) => ({
    ...{ kind, count, opcodes: opcodes.size, code, site },
    ...(fetch && { fetch: { start: fetch.start, offset: fetch.offset } }),
  });
  const { states } = new VmView(lifted, explained);
  const inOrder = Array.from({ length: states.length }, (_, n) => states.step(n).run);
  const first = lifted.runs.map((_, run) => inOrder.indexOf(run));
  const runs = lifted.runs.map(({ parent, program, gave }, run) => ({
    parent: parent?.run ?? null,
    steps: lifted.steps.filter((step) => step.run === run).length,
    first: first[run] < 0 ? null : first[run],
    ...(program !== undefined && { program: `#${program}` }),
    gave: valueText(gave),
  }));
  const others = lifted.dispatch.others.map(placeOf);
  return {
    dispatch: { ...placeOf(lifted.dispatch), number: chosen.number, others },
    ...{ reading, runs, score: explained.score },
  };
}
/** Whether only places that are known by what they call could be the VM, which the core does not ask yet */
const isByCalls = (records, { chosen, others }) =>
  (chosen?.tried?.verdict !== 'same' || chosen.number > others.length + 1) && doingLikeOne(records).length > 0;

async function bothOf(records) {
  const runScript = once();
  const choice = await chooseVm(records, runScript);
  if (isByCalls(records, choice)) return null;
  const opened = new OpenTrace(records).choose({ runScript });
  if (!choice.chosen) {
    const none = { message: readingOf(choice).candidates.length ? noProgram(choice).message : /^No place was found/ };
    await assert.rejects(opened, none);
    return { choice };
  }
  const vm = await opened;
  assert.deepEqual(vm.about, aboutOf(choice));
  return { choice, vm, runScript };
}
test('random scripts', { skip, timeout: 3_600_000 }, async (t) => {
  const states = new Map();
  for (let seed = SEED; seed < SEED + COUNT; seed++) {
    const [records] = await traceOf(randomBeginning(randomFrom(seed * 7919))).catch(() => []);
    const both = records && (await bothOf(records).catch((e) => assert.fail(`${seed}: ${e.message}`)));
    const state = both ? readingOf(both.choice).state : 'not compared';
    states.set(state, (states.get(state) ?? 0) + 1);
  }
  t.diagnostic(JSON.stringify([...states]));
  assert.ok((states.get('not compared') ?? 0) < COUNT / 2, 'too few were compared');
});

// `1000 < x` goes another way than the recording did.
const VM = `var t = (function (c, x) { var s = [], p = 0, H = [
  () => s.push(c[p++]), () => s.push(x), () => s.push(s.pop() + s.pop()), () => s.push(s.pop() * s.pop()),
  () => s.push(s.pop() < s.pop() ? 1 : 0), () => { const to = c[p++]; if (s.pop()) p = to; }, () => { p = -1; }];
  while (p >= 0) H[c[p++]](); return s.pop();
})([0, 1000, 1, 4, 5, 12, 1, 0, 3, 3, 6, 6, 1, 0, 9, 2, 6], 7); t`;

test('it is asked what it held, and a person says what a value is', { skip, timeout: 300_000 }, async () => {
  const [records] = await traceOf(VM);
  const { choice, vm } = await bothOf(records);
  const { lifted, explained } = choice.chosen;
  const view = new VmView(lifted, explained);
  const { bytes, ...meta } = view.meta;
  assert.ok(bytes > 0);
  assert.deepEqual(vm.ask('meta'), plain(meta));
  for (let n = 0; n < lifted.steps.length; n++) assert.deepEqual(vm.ask('step', n), plain(view.step(n)));
  const { slot } = meta.roles.find((role) => role.role !== 'program');
  vm.ask('says', [[slot, 'registers']]);
  const own = new VmView(lifted, explained, { choices: new Map([[slot, 'registers']]) });
  assert.deepEqual(vm.ask('meta').roles, plain(own.meta.roles));
  assert.throws(() => vm.ask('nothing like it'), /nobody knows nothing like it/);
});
test('it says what it is made of, for whoever knows what it should be', { skip, timeout: 300_000 }, async () => {
  const [records] = await traceOf(VM);
  const { choice, vm } = await bothOf(records);
  const { lifted, explained } = choice.chosen;
  const { steps, opcodes, listing, params } = vm.inside(1);
  assert.deepEqual(
    steps.map(([pc, opcode]) => [pc, opcode]),
    lifted.steps.filter((step) => step.run === 0).map((step) => [step.pc, step.opcode]),
  );
  assert.equal(opcodes, explained.opcodes.size);
  assert.equal(listing.length, vm.rows(1).length);
  assert.equal(params.length, vm.code(1).params.length);
  const known = [...explained.opcodes.values()].map((one) => one.opcode);
  assert.deepEqual(vm.formulas.map(([opcode]) => opcode).sort(), known.sort());
});

test('a person opens one place', { skip, timeout: 300_000 }, async () => {
  const [records] = await traceOf(VM);
  const { about } = await new OpenTrace(records).choose({ which: 1, runScript: once() });
  assert.equal(about.dispatch.number, 1);
  assert.equal(about.reading.candidates.length, 1);
  await assert.rejects(new OpenTrace(records).choose({ which: 9 }), /There is no dispatcher 9/);
});
// Behind each comparison stands an instruction that runs nowhere else, and then the next comparison.
const DEEP = `function g(x) { const regs = [x], c = [1, 3, 2, 1, 4, 2, 3, 1, 5, 2, 1, 8, 3, 5, 100, 16, 4, 7, 1, 2, 5, 1000,
    23, 4, 8, 2, 1, 6, 5, 9000, 32, 4, 9, 2, 4]; let p = 0, h = 7;
  while (true) switch (c[p++]) { case 1: h = Math.imul(h, 31) + c[p++] | 0; break; case 2: h = h ^ regs[0]; break;
    case 3: h = h * 3 | 0; break; case 4: return h;
    case 5: { const k = c[p++], t = c[p++]; if (regs[0] > k) p = t + 1; break; }
    case 7: h = h * 5 | 0; break; case 8: h = h - regs[0] | 0; break; case 9: h = h << 2; break; } }\ng(9)`;
test('the ways of more inputs', { skip, timeout: 600_000 }, async () => {
  const [records] = await traceOf(DEEP);
  const { choice, vm, runScript } = await bothOf(records);
  const made = new Map(); // Both ask for the same traces.
  const trace = async (script) => {
    if (!made.has(script)) made.set(script, (await traceOf(script))[0]);
    return made.get(script);
  };
  const wider = await moreWays(choice.chosen.trial, trace, runScript);
  const traces = made.size;
  const wide = await vm.widened(trace);
  const { about } = wide;
  assert.equal(made.size, traces, 'the core asked for other traces');
  assert.ok(traces >= 2);
  assert.equal(about.inputs, wider.inputs);
  assert.ok(about.inputs > 0);
  assert.equal(about.runs.length, wider.lifted.runs.length);
  assert.deepEqual(about.score, wider.explained.score);
  assert.deepEqual(about.reading, plain(wider.reading));
  assert.equal(wide.ask('step', 0).address, wider.lifted.steps[0].pc, 'the wider one is open');
});
test('it says why there are no more ways', { skip, timeout: 300_000 }, async () => {
  const [records] = await traceOf(VM.replace(/\[0, 1000,.*?\]/, '[1, 1, 3, 0, 9, 2, 6]')); // x * x + 9
  const { choice, vm, runScript } = await bothOf(records);
  const trace = async (script) => (await traceOf(script))[0];
  const { why } = await moreWays(choice.chosen.trial, trace, runScript);
  const { about } = await vm.widened(trace);
  assert.ok(why);
  assert.equal(about.notWider, why);
  assert.equal(about.dispatch.number, 1);
});
// A script runs in a function for more inputs, and then `t` is a variable that the VM leaves its result in. Only the
// core knows such a result.
test('the ways of more inputs for a script with variables of its own', { skip, timeout: 300_000 }, async () => {
  const [records] = await traceOf(VM);
  const runScript = once();
  const vm = await new OpenTrace(records).choose({ runScript });
  assert.ok(vm.about.reading.trial.left > 0);
  const { about } = await vm.widened(async (script) => (await traceOf(script))[0]);
  assert.equal(about.inputs, 1, about.notWider);
  assert.equal(about.reading.state, 'checked');
  const { tried, same } = about.reading.trial;
  assert.equal(same, tried);
});
