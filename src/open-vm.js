// A VM that the core in Rust lifted and keeps open: its place is chosen, its program tried, and then it is asked. What
// the core needs from outside is done here: scripts are run, and traces of more inputs are made.
import { wholeQuestion } from './core.js';
import { OpenCore } from './in-core.js';
import { stepsOf } from './shadow.js';

/**
 * { core, about } of the VM in the records of one thread. `about` is that of core/src/opened.rs.
 * `which`: the place that a person wants, 1 for the one that is used the most. Else the best one is chosen.
 * `runScript(script, how)`: as resultOf() of src/run-script.js, or nothing where no script can run.
 * `limits`: as those of wholeQuestion()
 */
export async function openVm(records, { which = 0, runScript, ...limits } = {}) {
  const core = new OpenCore();
  const question = wholeQuestion(records, limits);
  const said = core.open(question, stepsOf(records), { which, canRun: Boolean(runScript) });
  return { core, about: await answered(core, said, { runScript }) };
}
/** The same VM with the ways of other inputs. `trace(script)` gives the records of its thread. */
export const widenVm = async ({ core }, how) => ({ core, about: await answered(core, core.widen(), how) });

// Does what the core asks for until it knows enough.
async function answered(core, first, { runScript, trace }) {
  let said = first;
  while (said.run !== undefined || said.trace !== undefined) {
    if (said.trace === undefined) {
      const how = {};
      said = core.ran(await runScript(said.run, how), how.why);
    } else {
      const records = await trace(said.trace);
      said = core.traced(wholeQuestion(records), stepsOf(records));
    }
  }
  return said;
}
