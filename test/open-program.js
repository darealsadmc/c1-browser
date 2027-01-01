// The program of a VM as C1 gets it from the core alone: which place it took, how sure it is, and the code.
import vm from 'node:vm';
import { openVm } from '../src/open-vm.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { sourcesOf } from './told-code.js';
import { asked } from './whole-lifts.js';

/** { reading, none, code, params } of a script. `params`: the names of what the program takes */
export async function programIn(script) {
  const [records] = await traceOf(script);
  const { about } = await openVm(records, { runScript: resultOf });
  const program = JSON.parse(asked('code', records, { sources: sourcesOf(records) }, { isRepaired: true }));
  const code = program?.lines?.map(([text]) => text).join('\n') ?? '';
  const params = program?.params?.map(([name]) => name) ?? [];
  return { reading: about.reading, none: about.none, code, params };
}
/** What the code gives for each of these lists of inputs. It throws where it does not know what comes next. */
export function givenBy(code, inputs) {
  const stopped = (why) => {
    throw new Error(`stopped: ${why}`);
  };
  const program = vm.runInNewContext(`(stopped, unexplained) => ${code}`)(stopped, stopped);
  return inputs.map((list) => program(...list));
}
