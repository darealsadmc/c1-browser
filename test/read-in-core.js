// A small VM read by the core: what it says of the program, and what that program gives for other inputs.
import vm from 'node:vm';
import { solved } from '../bench/benchmark/inside.js';
import { tryProgram } from '../bench/benchmark/analyse.js';
import { traceOf } from '../src/step-traces.js';
import { vmOf } from './analysis.js';

const called = (source, inputs) => `${source}(${inputs.map((v) => JSON.stringify(v)).join(', ')})`;

/**
 * Two recordings of a function that is a VM: { state, why, code, tried }. `tried(inputs)`: what its program makes of
 * inputs, `right`, `wrong` or that it stopped, see tryProgram() of the benchmark
 */
export async function readInCore(source, recorded, second) {
  const [[records], [other]] = [await traceOf(called(source, recorded)), await traceOf(called(source, second))];
  const open = await vmOf(records);
  const { state, why } = open.reading;
  const made = solved(open, 1, other);
  const answer = (inputs) => vm.runInNewContext(called(source, inputs));
  const test = { seen: recorded, given: (all) => all, answer };
  return { state, why: why.join(), code: made.code, tried: (inputs) => tryProgram(made, test, inputs).verdict };
}
