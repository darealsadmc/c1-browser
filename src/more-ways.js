// The ways of more inputs in one program. A recording holds only the ways that its own input took. The trial with other
// inputs (src/trial.js) knows some that lead the program elsewhere: the script runs again with the recorded input and
// then with each of these, and as all of that is one recording, the ways of all runs belong to one program.
import { chooseVm, readingOf } from './candidates.js';
import { decompile } from './decompile.js';
import { scriptFor, tryNewInputs } from './trial.js';

const ROUNDS = 4; // An input that leads somewhere new can show a place where the next one stops
const MOST = 16; // Inputs beside the recorded one

/**
 * { records, lifted, explained, trial, reading, inputs } or { why }. `trial` is the one of the recording itself, and
 * `trace(script)` gives the records of a script. The first run is the recorded input, `inputs` says how many others
 * there are.
 */
export async function moreWays(trial, trace, runScript) {
  if (!trial?.base) return { why: 'the program could not be tried with other inputs' };
  if (trial.differs) return { why: 'the program gives something else than the script for another input' };
  const { base } = trial;
  let [best, inputs] = [null, []];
  let { ways, left } = trial;
  for (let n = 0; n < ROUNDS && ways.length && inputs.length < MOST; n++) {
    inputs = [...inputs, ...ways].slice(0, MOST);
    const records = await trace(scriptFor(base.source, [[], ...inputs], { ...base, isWhole: true }));
    const found = await lifted(records, base, runScript);
    if (!found || found.trial.left >= left) break;
    ({ ways, left } = found.trial);
    best = { ...found, inputs: inputs.length };
  }
  if (best) return best;
  return { why: ways.length ? 'more inputs did not make it wider' : 'no other input led it anywhere else' };
}

async function lifted(records, base, runScript) {
  const choice = await chooseVm(records, runScript);
  const { chosen } = choice;
  if (chosen?.tried?.verdict !== 'same') return null;
  const { lifted, explained } = chosen;
  const trial = await tryNewInputs(records, lifted, decompile(lifted, explained), runScript, base);
  if (trial.why || trial.differs) return null;
  return { records, lifted, explained, trial, reading: readingOf({ ...choice, chosen: { ...chosen, trial } }) };
}
