// A whole trial in Rust beside the one of src/trial.js. Both are given the same answers: the scripts of JavaScript are
// run, and what each of them gave is handed to Rust, which has to ask for the same scripts in the same order.
import { decompile } from '../src/decompile.js';
import { explain } from '../src/explain.js';
import { peeled } from '../src/peel.js';
import { withoutDefaults } from '../src/program-heading.js';
import { inputText, sourceOf, tryNewInputs } from '../src/trial.js';
import { inRust, takenOf, unchangedOf } from './trial-entries.js';

/** `runScript` that keeps what it was asked and what came out: { runScript, asked, answers } */
export function kept(runScript) {
  const [asked, answers] = [[], []];
  const run = async (script, how = {}) => {
    asked.push(script);
    const text = await runScript(script, how);
    answers.push(text ?? how.why ?? 'failed');
    return text;
  };
  return { runScript: run, asked, answers };
}
const baseOf = ({ source, bare, nth, loop, most, isFoundPicked }) => [source, bare, nth, loop, most, !!isFoundPicked];
/** What came out of tryNewInputs(), as c1-compare writes it */
export function saidOfTrial(trial) {
  const { why, detail = null, isPicked = false, differs, largest = null } = trial;
  const unchanged = unchangedOf(trial.unchanged);
  if (why) return { why, detail, picked: isPicked, unchanged };
  return {
    counts: [trial.tried, trial.stayed, trial.left, trial.beside, trial.answers],
    differs: differs ? [differs.input, differs.script, differs.program, differs.count, !!differs.isUnused] : null,
    unchanged,
    is: [trial.isLeft, trial.isConstant, trial.isEnough],
    largest,
    base: baseOf(trial.base),
    ways: trial.ways.map(inputText),
  };
}
/** [scripts, what came out] of Rust for the same program and answers, or null if it can not lift that place */
export function trialInRust({ records, lifted, made, names, source, answers, base }) {
  const line = {
    ...takenOf(lifted, made, names),
    ...(source.why ? { why: source.why } : source),
    ...(base && { base: baseOf(base) }),
    code: made.code,
    bare: withoutDefaults(made.code, made.params),
    answers,
  };
  return inRust(records, lifted, line, 'tried');
}
// Where two texts begin to differ, with a little of what stands there
export function splitAt(mine = 'nothing', other = 'nothing') {
  let at = 0;
  while (at < mine.length && mine[at] === other[at]) at++;
  const [a, b] = [mine, other].map((text) => text.slice(Math.max(0, at - 80), at + 120));
  return `letter ${at}\n  JS ${a}\n  RS ${b}`;
}
// After a difference the JavaScript looks for another function to put the inputs into, and it takes each for another
// one, so it does the same once more. Rust goes on only if it is another one. Nothing else may be left out here.
function withoutRepeating({ asked, answers, said }, base) {
  const half = asked.length / 2;
  const isSame = asked.slice(0, half).every((script, n) => script === asked[half + n]);
  if (base || !said.base?.at(-1) || !isSame) return { asked, answers, said };
  const first = { ...said, base: [...said.base.slice(0, -1), false] };
  return { asked: asked.slice(0, half), answers: answers.slice(0, half), said: first };
}
/** { said, difference }: what JavaScript says of this trial, and where Rust does something else, or null */
export function compareTrial({ records, lifted, made, base, trial, ...ran }) {
  const { asked, answers, said } = withoutRepeating({ ...ran, said: saidOfTrial(trial) }, base);
  const { names } = peeled(made, lifted.globals);
  const found = trialInRust({ records, lifted, made, names, source: sourceOf(records, lifted), answers, base });
  if (!Array.isArray(found)) return { said, difference: found ? found.fault : 'Rust has no such lift' };
  const [scripts, other] = found;
  const n = asked.findIndex((script, n) => script !== scripts[n]);
  if (n >= 0) {
    const where = `script ${n + 1} of ${asked.length}, ${splitAt(asked[n], scripts[n])}`;
    return { said, difference: scripts[n] ? where : `${where}\n  RS ${JSON.stringify(other).slice(0, 1500)}` };
  }
  const [a, b] = [said, other].map((one) => JSON.stringify(one));
  return { said, difference: a === b ? null : splitAt(a, b) };
}
/** What Rust does differently when a program runs with the recorded input, as tryOnRecorded() does it, or null */
export function compareOnRecorded({ records, lifted, run, made, asked, answers, tried }) {
  const bare = withoutDefaults(made.code, made.params);
  const line = { ...takenOf(lifted, made, new Map()), run: lifted.runs.indexOf(run), code: made.code, bare, answers };
  const found = inRust(records, lifted, line, 'on-recorded');
  if (!Array.isArray(found)) return found ? found.fault : 'Rust has no such lift';
  const { verdict, why, detail = null, compared = null, isMissing = false, isAstray = false } = tried;
  const [a, b] = [[asked, [verdict, why, detail, compared, isMissing, isAstray]], found].map((x) => JSON.stringify(x));
  return a === b ? null : splitAt(a, b);
}
/** The same for a place that chooseVm() of src/candidates.js has chosen: its trial is made once more */
export async function differenceOf(records, { lifted, explained }, runScript) {
  const made = decompile(lifted, explained ?? explain(lifted));
  const { asked, answers, runScript: run } = kept(runScript);
  const trial = await tryNewInputs(records, lifted, made, run);
  return compareTrial({ records, lifted, made, asked, answers, trial });
}
