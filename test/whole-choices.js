// Which place of a trace is a VM and how sure that is, in Rust beside src/candidates.js. Rust is given the answers of
// the scripts that the JavaScript ran and the programs that it decompiled, and lifts each place itself.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { doingLikeOne } from '../src/call-sites.js';
import { chooseVm, noProgram, readingOf } from '../src/candidates.js';
import { liftQuestion } from '../src/core.js';
import { decodersOf } from '../src/decoders.js';
import { decompile } from '../src/decompile.js';
import { explain } from '../src/explain.js';
import { findDispatch, lift } from '../src/lift.js';
import { withoutDefaults } from '../src/program-heading.js';
import { stepsOf } from '../src/shadow.js';
import { sourceOf } from '../src/trial.js';
import { programOf } from './core.js';
import { takenOf } from './trial-entries.js';
import { kept, splitAt } from './whole-trials.js';

const LEAST_SCRIPTS = 3; // Of a trial

// What the decompiler makes of a place, or null if it has no instructions
function programAt(records, dispatch) {
  const lifted = lift(records, { dispatch });
  if (!lifted.steps.length) return null;
  const made = decompile(lifted, explain(lifted));
  const source = sourceOf(records, lifted);
  return {
    ...takenOf(lifted, made, new Map()),
    ...(source.why ? { why: source.why } : source),
    ...{ code: made.code, bare: withoutDefaults(made.code, made.params), rests: made.rests ?? [] },
  };
}
function saidOf(choice) {
  const reading = readingOf(choice);
  const { state, why, detail = null, compared = null, candidates, trial, assumed = [], differs = null } = reading;
  const told = ({ kind, times, opcodes, site, number, dropped = null, detail: of = null }) =>
    [kind, times, opcodes, site, number, dropped, of]; // prettier-ignore
  return {
    ...{ number: choice.chosen?.number ?? null, state, why, detail, compared, candidates: candidates.map(told) },
    trial: trial ? [trial.tried, trial.same, trial.answers, trial.left, trial.other] : null,
    ...{ assumed, differs, unchanged: reading.unchanged ?? [], none: noProgram(choice).message },
  };
}
// The JavaScript does a trial twice when its program differs, see whole-trials.js. How many scripts it ran for nothing
function repeatedAtEnd(asked) {
  const long = asked.length;
  for (let k = long >> 1; k >= LEAST_SCRIPTS; k--)
    if (asked.slice(-k).every((script, n) => script === asked[long - 2 * k + n])) return k;
  return 0;
}
/**
 * { said, difference }: what the JavaScript says, and where Rust says something else, or null. Without `said` the
 * JavaScript also asked places that are only known by what they call, and Rust does not do that yet.
 */
export async function differenceOfChoice(records, runScript, isWithoutCalls = false) {
  const { asked, answers, runScript: run } = kept(runScript);
  const first = findDispatch(records);
  const choice = await chooseVm(records, run, first);
  const isSure = choice.chosen?.tried?.verdict === 'same';
  if (!isWithoutCalls && (!isSure || choice.chosen.number > choice.others.length + 1) && doingLikeOne(records).length)
    return { said: null, difference: null };
  const said = saidOf(choice);
  if (said.state === 'differs') asked.length -= repeatedAtEnd(asked);
  const places = first ? [first, ...first.others.map((one) => ({ ...one, plain: first.plain }))] : [];
  const judged = places.slice(0, said.candidates.length);
  const folder = mkdtempSync(path.join(tmpdir(), 'c1-choice-'));
  try {
    const at = (name, text) => {
      writeFileSync(path.join(folder, name), text);
      return path.join(folder, name);
    };
    const question = (_, n) => at(`question${n}`, liftQuestion(records, decodersOf(records), { which: n + 1 }));
    const line = {
      ...{ questions: judged.map(question), steps: at('steps', stepsOf(records)), answers },
      programs: judged.map((dispatch) => programAt(records, dispatch)),
    };
    const file = at('line', JSON.stringify(line));
    const out = execFileSync(programOf('c1-compare'), ['choice', file], { encoding: 'utf8', maxBuffer: 1 << 28 });
    const [mine, other] = [JSON.stringify([asked, said]), out.trim()];
    return { said, difference: mine === other ? null : splitAt(mine, other) };
  } finally {
    rmSync(folder, { recursive: true });
  }
}
