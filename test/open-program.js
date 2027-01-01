// The program of a VM as C1 gets it from the core alone: which place it took, how sure it is, and the code.
import { runInNewContext } from 'node:vm';
import { traceOf } from '../src/step-traces.js';
import { programOf, vmOf } from './analysis.js';

/** { reading, code, params } of a script. `params`: the names of what the program takes */
export async function programIn(script) {
  const [records] = await traceOf(script);
  const vm = await vmOf(records);
  const { code, params } = programOf(vm);
  return { reading: vm.reading, code, params: params.map(({ name }) => name) };
}
/** What the code gives for each of these lists of inputs. It throws where it does not know what comes next. */
export function givenBy(code, inputs) {
  const stopped = (why) => {
    throw new Error(`stopped: ${why}`);
  };
  const program = runInNewContext(`(stopped, unexplained) => ${code}`)(stopped, stopped);
  return inputs.map((list) => program(...list));
}
