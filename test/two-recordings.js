// Two recordings of one place that picks code by a number, with other input, and the lifts of both. C1_SEED takes other
// programs and other VMs of the benchmark.
import { CASES } from '../bench/benchmark/cases.js';
import { no, yes } from '../bench/lookalikes.js';
import { lift } from '../src/lift.js';
import { stepsOf } from '../src/shadow.js';
import { traceOf } from '../src/step-traces.js';
import { liftedFrom, randomFrom, scripts } from './random-lifts.js';

const FIRST = [9, 14, 3, 27, 8, 1, 30, 22, 5];
const OTHERS = [
  [9, 14, 3, 27, 8, 1, 30, 22, 6],
  [2, 2, 40],
];
const MOST = 60_000; // Bytes of the steps in a trace
const CHANGES = 2;
const SEED = Number(process.env.C1_SEED ?? 1);

const again = (script) => script.replaceAll('[5,12,7,30],6,11', '[31,2,9],3,40').replaceAll('[6, 11]', '[3, 40]');
function* pairs() {
  for (const [number, name, script] of scripts())
    if (number % 2 && script && again(script) !== script) yield [name, script, again(script)];
  for (const [name, source] of Object.entries({ ...yes, ...no }))
    for (const input of OTHERS) yield [`${name} ${input}`, source(FIRST), source(input)];
  for (const { name, load } of CASES.filter((_, n) => n % 8 === SEED % 8)) {
    const { script, seen, second } = load();
    yield [name, script(seen), script(second)];
  }
}
const apart = (lifted) => ({
  ...lifted,
  steps: lifted.steps.map((step) => ({
    ...step,
    kind: `${step.pc}`,
    stretches: step.stretches.map((s) => ({ ...s, reads: new Map() })), // No operands either
  })),
});
// Each step stands right before the one that ran before it.
const backwards = (lifted) => ({
  ...lifted,
  steps: lifted.steps.map((step, n) => ({ ...step, pc: lifted.steps.length - n })),
});
/** The same lift, whose steps have the address, opcode or stretches of another one in places, or go back */
function mixed(lifted, below) {
  const { length } = lifted.steps;
  const often = 1 + below(8);
  const what = [['pc'], ['kind'], ['stretches'], ['pc', 'kind', 'stretches']][below(4)];
  const by = () =>
    below(often) ? {} : Object.fromEntries(what.map((name) => [name, lifted.steps[below(length)][name]]));
  const changed = new Map(lifted.steps.map((step) => [step, { ...step, ...by() }]));
  const runs = lifted.runs.map((run) => ({
    ...run,
    ...(run.parent && { parent: { ...run.parent, step: changed.get(run.parent.step) } }),
  }));
  const steps = [...changed.values()];
  return { ...lifted, steps: below(3) ? steps : steps.sort((a, b) => b.pc - a.pc), runs };
}
/**
 * [name, lift, lift of the other recording or null]. Also what random changes make of both, a second recording in which
 * the place never ran, one that went through other addresses only, lifts in which no opcode
 * stands twice or has operands, and lists that are read from their end.
 */
export async function* recordedTwice() {
  let seed = SEED * 1000;
  for (const [name, script, second] of pairs()) {
    const [records] = await traceOf(script);
    const lifted = stepsOf(records).length < MOST && (await liftedFrom(script));
    if (!lifted) continue;
    const other = lift((await traceOf(second))[0], { like: lifted });
    yield [name, lifted, other];
    const far = other.steps.map((step) => ({ ...step, pc: step.pc + 10_000 }));
    yield [`${name}, never there`, lifted, { ...other, steps: [], runs: [] }];
    yield [
      `${name}, elsewhere`,
      lifted,
      { ...other, steps: far, runs: other.runs.map((r) => ({ ...r, parent: null })) },
    ];
    yield [`${name}, once`, lifted, null];
    yield [`${name}, an opcode for each address`, apart(lifted), apart(other)];
    yield [`${name}, backwards`, backwards(lifted), backwards(other)];
    for (let n = 1; n <= CHANGES; n++) {
      yield [`${name}, first changed ${n}`, mixed(lifted, randomFrom(seed++)), other];
      yield [`${name}, second changed ${n}`, lifted, mixed(other, randomFrom(seed++))];
    }
  }
}
