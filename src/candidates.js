// Which place of a script is the dispatcher of a VM. Many loops pick code by numbers from memory: decoders, parsers and
// flattened code do it as well, and their formulas fit just as good. So the places that look most like one are lifted
// one after another, and each has to stand three questions:
//
//   does it run a program, with instructions that differ and pass values on (src/is-vm.js)
//   does its program give what the script got, when it runs with the recorded input (src/recorded-result.js)
//   does the work of the script happen inside of it, or is it only a helper on the way
import { decompile } from './decompile.js';
import { explain } from './explain.js';
import { isVm } from './is-vm.js';
import { findDispatch, lift } from './lift.js';
import { tryOnRecorded } from './recorded-result.js';

const MOST = 5; // Places that are tried
const HALF = 0.5;
const NEARLY = 0.9; // Of its steps, for one that is taken although its result could not be checked
const PATIENCE = 30_000; // Milliseconds after which no other place is tried
const percent = (x) => `${Math.round(x * 100)}%`;

const WHY = {
  parser: 'the numbers it reads pick no instructions that differ',
  list: 'it goes through a list once and straight on, as flattened code does',
};

/** The share of the steps of V8 that ran inside the runs, from the moment when the first of them began. */
export function workOf({ runs, steps, total }) {
  const outer = runs.filter((r) => !r.parent);
  if (!outer.length || !steps.length) return 0;
  const inside = outer.reduce((sum, r) => sum + Math.min(r.until, total) - r.from, 0);
  return inside / Math.max(1, total - outer[0].from);
}

// { dispatch, lifted, explained, made, verdict, work, tried, against, doubts }: `against` are reasons why it is no VM.
async function judged(records, dispatch, runScript) {
  const lifted = lift(records, { dispatch });
  const one = { dispatch, lifted, against: [], doubts: [], work: 0, tried: null };
  if (!lifted.steps.length) return { ...one, against: ['no instruction could be cut out'] };
  const { verdict, why, back, hasOperands } = isVm(lifted);
  one.work = workOf(lifted);
  if (WHY[verdict]) return { ...one, verdict, against: [WHY[verdict]] };
  const explained = explain(lifted);
  const made = decompile(lifted, explained);
  one.tried = await tryOnRecorded(made, lifted, lifted.runs[0], runScript);
  if (one.tried.verdict === 'other' || one.tried.verdict === 'nothing') one.against.push(one.tried.why);
  if (one.tried.verdict === 'stopped') {
    one.doubts.push(`its result could not be checked: ${one.tried.why}`);
    // A reader of data goes from the beginning to the end as well.
    const straight = 'it read its list once from the beginning to the end';
    if (!back && hasOperands) one.doubts.push(straight);
    if (!back && !hasOperands) one.against.push(`${straight}, no instruction took an operand, and ${one.tried.why}`);
  }
  if (one.work < HALF) {
    const elsewhere = `${percent(1 - one.work)} of what the script did from then on happened outside of it`;
    // Without a result that was checked, a small loop beside the real work is taken for what it looks like.
    (one.tried.verdict === 'same' ? one.doubts : one.against).push(elsewhere);
  }
  return { ...one, verdict, why, explained, made };
}

const isEnough = ({ against, doubts, tried, work, explained }) => {
  if (against.length || (tried.verdict !== 'same' && doubts.length > 1)) return false;
  if (tried.verdict === 'same') return work >= HALF;
  const { steps, stepsExplained } = explained.score;
  return work >= HALF && stepsExplained >= steps * NEARLY;
};
const RESULT = ['stopped', 'same'];
const rank = ({ tried, work, dispatch }) => [RESULT.indexOf(tried.verdict), work, dispatch.count];
const isBetter = (a, b) => {
  const [x, y] = [rank(a), rank(b)];
  const n = x.findIndex((v, k) => v !== y[k]);
  return n < 0 ? 0 : y[n] - x[n];
};

/**
 * Tries the places that look like a dispatcher, the most used first, and gives { chosen, others }: the best one that
 * nothing speaks against, or null, and all others with the reasons why not.
 */
export async function chooseVm(records, runScript) {
  const first = findDispatch(records);
  if (!first) return { chosen: null, others: [] };
  const { others, plain } = first;
  const all = [];
  const began = performance.now();
  const places = [first, ...others.map((d) => ({ ...d, plain }))].slice(0, MOST);
  for (const [n, dispatch] of places.entries()) {
    const one = { ...(await judged(records, dispatch, runScript)), number: n + 1 };
    all.push(one);
    // What picks code inside of a program that is understood is a part of it.
    if (isEnough(one) || performance.now() - began > PATIENCE) break;
  }
  const [chosen = null] = all.filter((one) => !one.against.length).sort(isBetter);
  return { chosen, others: all.filter((one) => one !== chosen) };
}

/**
 * How sure the reading is: { state, why, candidates }. `checked`: its program gives the recorded result. `open`: that
 * could not be tried, `why` says what for. `none`: something speaks against every place. No text of the page but the
 * result itself, which can stand in `why` and `dropped`.
 */
export function readingOf({ chosen, others }) {
  const all = [...(chosen ? [chosen] : []), ...others].map((one) => ({
    kind: one.dispatch.kind,
    times: one.dispatch.count,
    opcodes: one.dispatch.opcodes.size,
    site: one.dispatch.site,
    number: one.number,
    dropped: one === chosen ? undefined : reasonOf(one),
  }));
  const candidates = all.sort((a, b) => a.number - b.number);
  if (!chosen)
    return { state: 'none', why: ['no place was found whose program gives what the script got'], candidates };
  const isChecked = chosen.tried.verdict === 'same';
  return {
    state: isChecked ? 'checked' : 'open',
    why: [chosen.tried.why, ...chosen.doubts.slice(isChecked ? 0 : 1)],
    candidates,
  };
}

const placeOf = ({ dispatch }) => `${dispatch.site} (${dispatch.count} times, ${dispatch.opcodes.size} numbers)`;
const reasonOf = ({ against, doubts, tried }) =>
  against.join('; ') ||
  doubts.join('; ') ||
  (tried?.verdict === 'same' ? 'gives its result too, but less' : 'less likely');

/** What a person has to know about the choice, as short sentences. */
export const told = (others) => others.map((one) => `${placeOf(one)}: ${reasonOf(one)}`);
