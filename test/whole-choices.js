// Which place of a trace is a VM and how sure that is, in Rust beside src/candidates.js. Rust is given the answers of
// the scripts that the JavaScript ran and the programs that it decompiled, and lifts each place itself.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { doingLikeOne } from '../src/call-sites.js';
import { chooseVm, noProgram, readingOf } from '../src/candidates.js';
import { liftQuestion, wholeQuestion } from '../src/core.js';
import { decodersOf } from '../src/decoders.js';
import { decompile } from '../src/decompile.js';
import { explain } from '../src/explain.js';
import { findDispatch, lift } from '../src/lift.js';
import { moreWays } from '../src/more-ways.js';
import { withoutDefaults } from '../src/program-heading.js';
import { stepsOf } from '../src/shadow.js';
import { sourceOf } from '../src/trial.js';
import { programOf } from './core.js';
import { takenOf } from './trial-entries.js';
import { kept, splitAt } from './whole-trials.js';

const LEAST_SCRIPTS = 3; // Of a trial
const MOST_PLACES = 5; // That a choice looks at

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
  return { number: choice.chosen?.number ?? null, ...saidIn(readingOf(choice)), none: noProgram(choice).message };
}
function saidIn(reading) {
  const { state, why, detail = null, compared = null, candidates, trial, assumed = [], differs = null } = reading;
  const told = ({ kind, times, opcodes, site, number, dropped = null, detail: of = null }) =>
    [kind, times, opcodes, site, number, dropped, of]; // prettier-ignore
  return {
    ...{ state, why, detail, compared, candidates: candidates.map(told) },
    trial: trial ? [trial.tried, trial.same, trial.answers, trial.left, trial.other] : null,
    ...{ assumed, differs, unchanged: reading.unchanged ?? [] },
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
  const [mine, other] = inRust('choice', (at) => ({ ...placesOf(records, at, said.candidates.length), answers }));
  const text = JSON.stringify([asked, said]);
  return {
    said,
    difference: text === JSON.stringify([mine, other]) ? null : splitAt(text, JSON.stringify([mine, other])),
  };
}
// The places of a trace for Rust. `at(name, text)` keeps a file, and `most`: how many of them can be asked for.
function placesOf(records, at, most = MOST_PLACES) {
  const first = findDispatch(records);
  const places = first ? [first, ...first.others.map((one) => ({ ...one, plain: first.plain }))] : [];
  const judged = places.slice(0, most);
  const question = (_, n) => at('question', liftQuestion(records, decodersOf(records), { which: n + 1 }));
  return {
    ...{ questions: judged.map(question), steps: at('steps', stepsOf(records)) },
    whole: at('whole', wholeQuestion(records)),
    programs: judged.map((dispatch) => programAt(records, dispatch)),
  };
}
// What c1-compare answers to a line in this mode: the scripts it asked for, and what it says
function inRust(mode, lineOf) {
  const folder = mkdtempSync(path.join(tmpdir(), 'c1-choice-'));
  let files = 0;
  const at = (name, text) => {
    const file = path.join(folder, `${name}${++files}`);
    writeFileSync(file, text);
    return file;
  };
  try {
    const file = at('line', JSON.stringify(lineOf(at)));
    return JSON.parse(execFileSync(programOf('c1-compare'), [mode, file], { encoding: 'utf8', maxBuffer: 1 << 28 }));
  } finally {
    rmSync(folder, { recursive: true });
  }
}
/**
 * The same for the ways of more inputs in one program, src/more-ways.js. `trace(script)` gives the records of a
 * script. Also gives how many other inputs there were, `inputs`, and how many traces were made, `rounds`.
 */
export async function differenceOfMoreWays(records, trace, runScript) {
  const { asked, answers, runScript: run } = kept(runScript);
  const { chosen } = await chooseVm(records, run, findDispatch(records));
  if (chosen?.trial?.differs) asked.length -= repeatedAtEnd(asked);
  const traces = [records];
  const traced = async (script) => {
    asked.push(script);
    traces.push(await trace(script));
    return traces.at(-1);
  };
  const { why, inputs, reading } = await moreWays(chosen?.trial, traced, run);
  const said = why ? { why } : { inputs, said: saidIn(reading) };
  const [mine, other] = inRust('more-ways', (at) => ({ traces: traces.map((one) => placesOf(one, at)), answers }));
  // Which place it was and what to say when there is none is no part of what the JavaScript gives here.
  if (other.said) for (const name of ['number', 'none']) delete other.said[name];
  const texts = [JSON.stringify([asked, said]), JSON.stringify([mine, other])];
  return { why, inputs, rounds: traces.length - 1, difference: texts[0] === texts[1] ? null : splitAt(...texts) };
}
