// Which place of a script is the dispatcher of a VM. Many loops pick code by numbers from memory: decoders, parsers and
// flattened code do it as well, and their formulas fit just as good. So the places that look most like one are lifted
// one after another, and each has to stand three questions:
//
//   does it run a program, with instructions that differ and pass values on (src/is-vm.js)
//   does its program give what the script got, when it runs with the recorded input (src/recorded-result.js)
//   does the work of the script happen inside of it, or is it only a helper on the way
//
// The one that is taken is then tried with inputs that nobody recorded, see src/trial.js.
import { elsewhereText, signsOf, unexplainedText } from './against.js';
import { dispatchFrom, doingLikeOne } from './call-sites.js';
import { decompile } from './decompile.js';
import { explain } from './explain.js';
import { findDispatch, lift } from './lift.js';
import { LOOSE } from './is-vm.js';
import { TooMuch, wasStopped } from './limit.js';
import { leftBy, memoryAfter, READS, tryOnRecorded } from './recorded-result.js';
import { parse } from './scopes.js';
import { Ref } from './shadow.js';
import { LEAST, tryNewInputs } from './trial.js';
import { writtenBy } from './trial-page.js';

const MOST = 5; // Places that are tried
const LARGE = ['lifted', 'explained', 'made']; // What a place holds for each step
const LONG = 50_000; // Instructions of a VM, from which on the first place that fits well is taken
const HALF = 0.5;
const NEARLY = 0.9; // Of its steps, for one that is taken although its result could not be checked
const OTHER_ANSWER =
  'the script gave something else in the end, so this is only a part of what it did, or it did not use it';
const NO_ANSWER = 'the script itself gave nothing back, so nothing tells whether this is all that it did';
const SAME_EACH_TIME = 'it takes nothing from outside, gives the same each time';
const NO_JAVASCRIPT = 'its code is no JavaScript, so nobody can run it: a part of it has no name that the code knows';
const OTHER_THAN_LEFT =
  'the script gave something else than what this left in its memory, so it did more with it or did not use it';
const BEHIND = 'or the script did more with what it took from the memory of the VM';
const MOST_CODE = 2e6; // Characters that are read again to know that
const ONLY_THAT = 'it was tried with no other input';
const PICKED = 'what the program begins with was chosen before it ran, and another input can choose something else';
export const RESTS = 'it takes for granted what was the same each time, and nothing proves that';
export const MOST_NAMED = 20; // Things that are taken for granted

// Its first run began with nothing but the list it reads and values that its own code sets, such as `var bits = 0`, and
// called nobody, so it gives the same for the same list. An input can be 0 or null as well.
// `program` is the number of a list, or a text that is the program itself.
const isList = (value, program) => (value instanceof Ref ? value.id : typeof value === 'string' && value) === program;
const isWithoutInput = ({ params, initial }, { steps, runs: [{ asWritten, program, made }] }) => {
  // One that goes on until its list ends reads data. It can fill a list of its own, such as `out = [0, 0, 0]`.
  const endsWithList = initial.cells.has(`${program}.length`);
  const isOwn = (value) => endsWithList && value instanceof Ref && made.has(value.id);
  return (
    params.every(
      ({ value, f }) => isList(value, program) || (!value && f?.[0] === 'var' && asWritten.has(f[1])) || isOwn(value),
    ) && steps.every((s) => s.stretches.every((x) => x.calls.every(({ callee }) => endsWithList && isReading(callee))))
  );
};
const isReading = (callee) => callee instanceof Ref && callee.what === 'native' && READS.test(callee.about);

// Whether the script gave in the end what a run of the VM gave, or what it left in a variable of the page or in its
// memory. Null if it gave nothing, as most scripts of a page do, or if only its own code can tell.
const isAnswer = (lifted) => {
  const ends = lifted.runs.filter((r) => r.end !== undefined);
  const isSame = (a, b) => a !== undefined && (a instanceof Ref ? a.id === b?.id : Object.is(a, b));
  if (ends.some((r) => [r.gave, ...writtenBy(lifted, r).values()].some((v) => isSame(v, r.end)))) return true;
  const left = (r) => (r.outputs.size ? leftBy(r, memoryAfter(lifted, r).cells) : []);
  if (ends.some((r) => left(r).some((v) => isSame(v, r.end)))) return true;
  return ends.some((r) => r.gave !== undefined) ? false : null;
};

// Whether the code of a program can be read at all. One that ran and gave a result was.
function isReadable(code) {
  if (code.length > MOST_CODE) return true;
  try {
    parse(code);
    return true;
  } catch {
    return false;
  }
}

// A reader of data goes through its list from one end to the other as well.
function askStraight(one, { hasOperands, isOneByOne, programs }) {
  const { verdict: result, why, isMissing } = one.tried;
  const straight = 'it read its list once from one end to the other';
  if (one.takesNothing)
    one.against.push(`${straight} and took nothing from outside, so it only unpacks what the list holds`);
  // Something of what decodes a text is mostly missing, and what it gives without it is another text.
  else if (isMissing) one.against.push(`${straight}, and ${why}`);
  else if (result === 'stopped' && !hasOperands)
    one.against.push(`${straight}, no instruction took an operand, and ${why}`);
  else if (result === 'stopped') one.doubts.push(straight);
  if (isOneByOne && programs > 1)
    one.doubts.push(`it read ${programs} lists, each from one piece to the next, so it may be a reader of texts`);
}

/**
 * Asks the questions of one place: { dispatch, lifted, explained, verdict, work, tried, against, doubts }. `against`
 * are reasons why it is no VM. Give `lifted` and `explained` if they are known.
 */
export async function judge(records, dispatch, runScript, known = {}) {
  const one = { dispatch, against: [], doubts: [], work: 0, tried: null };
  try {
    return await asked(one, records, runScript, known);
  } catch (e) {
    if (!(e instanceof TooMuch)) throw e;
    return { dispatch, against: [e.message], doubts: [], work: 0, tried: null };
  }
}
async function asked(one, records, runScript, known) {
  const { dispatch } = one;
  one.lifted = known.lifted ?? lift(records, { dispatch, limits: known.limits });
  const { lifted } = one;
  if (!lifted.steps.length) return { ...one, against: ['no instruction could be cut out'] };
  const { signs, work, share, missing, kind } = signsOf(lifted, dispatch);
  const { verdict, back } = signs;
  // What was counted at this place and not cut out has become a part of the instruction before. The formula of that one
  // is right for the recorded input, so its result says nothing.
  if (missing && !lifted.ended) one.against.push(missing);
  Object.assign(one, { work, share });
  if (kind) return { ...one, verdict, explained: known.explained, against: [kind] };
  const { explained = explain(lifted) } = known;
  // Nobody knows what the rest of it would have given, so what is there is shown and not run.
  if (lifted.ended) {
    const doubts = [lifted.ended, elsewhereText(work), unexplainedText(explained.score)].filter(Boolean);
    const tried = { verdict: 'stopped', why: lifted.ended };
    return { ...one, verdict, explained, doubts, tried, isPart: true, isAnswer: null };
  }
  const made = decompile(lifted, explained);
  one.takesNothing = isWithoutInput(made, lifted);
  one.rests = made.rests;
  one.tried = await tryOnRecorded(made, lifted, lifted.runs[0], runScript);
  const { verdict: result, why } = one.tried;
  if (result === 'other' || result === 'nothing') one.against.push(why);
  if (result === 'stopped') {
    one.doubts.push(`its result could not be checked: ${why}`);
    if (!isReadable(made.code)) one.doubts.push(NO_JAVASCRIPT);
  }
  if (!signs.back) askStraight(one, signs);
  // One that went back in its list is a program, but it can be a small part of a page.
  const elsewhere = elsewhereText(work);
  if (elsewhere) (back || result === 'same' ? one.doubts : one.against).push(elsewhere);
  const unexplained = unexplainedText(explained.score);
  if (unexplained) one.doubts.push(unexplained);
  if (signs.isLoose) one.doubts.push(LOOSE);
  one.isAnswer = isAnswer(lifted);
  if (/^(same|stopped)$/.test(result) && one.isAnswer === false) one.doubts.push(OTHER_ANSWER);
  if (result === 'same' && !one.against.length) one.made = made;
  return { ...one, verdict, explained };
}

const isEnough = ({ against, doubts, tried, work, share, lifted, explained, isPart, isAnswer: isIt }) => {
  // A loop at the end of a script can be small beside one before it.
  if (share < HALF && lifted?.steps.length < LONG) return false;
  if (against.length || isPart || (tried.verdict !== 'same' && doubts.length > 1)) return false;
  if (tried.verdict === 'same') return work >= HALF && isIt !== false; // Another place may give what the script gave
  // A program that leaves the recorded way with the recorded input is not the right one, or not all of it. It is only
  // taken if no other place is better. In a long trace each further one takes as long as the first.
  if (tried.isAstray && lifted.steps.length < LONG) return false;
  const { steps, stepsExplained } = explained.score;
  return work >= HALF && stepsExplained >= steps * NEARLY;
};
const RESULT = ['stopped', 'same'];
const rank = ({ tried, isAnswer: isIt, isPart, share, dispatch }) => [
  RESULT.indexOf(tried.verdict),
  isPart ? 0 : 1,
  isIt === false ? 0 : 1,
  share,
  dispatch.count,
];
const isBetter = (a, b) => {
  const [x, y] = [rank(a), rank(b)];
  const n = x.findIndex((v, k) => v !== y[k]);
  return n < 0 ? 0 : y[n] - x[n];
};

/**
 * Tries the places that look like a dispatcher, the most used first, and gives { chosen, others }: the best one that
 * nothing speaks against, or null, and all others with the reasons why not. `limits` of each lift, see src/limit.js.
 */
export async function chooseVm(records, runScript, first = findDispatch(records), limits) {
  const all = first ? await judgeAll(records, runScript, first, limits) : [];
  const best = bestOf(all);
  const isSure = best?.tried?.verdict === 'same' || wasStopped();
  let chosen = isSure
    ? (best ?? null)
    : ((await byItsCalls(records, runScript, all.length + 1, limits)) ?? best ?? null);
  await withTrial(records, chosen, runScript);
  // A reader of texts gives its text, whatever the VM around it is. Unless other inputs say that the script does no
  // more than that, the place where most of the work happens is the one to look at, though its result is open.
  const wider = isSmall(chosen) && bestOf(all.filter((one) => one.work >= HALF));
  if (wider) {
    chosen = { ...(await judge(records, wider.dispatch, runScript, { limits })), number: wider.number };
    all[all.indexOf(wider)] = chosen;
  }
  for (const one of all) delete one.made;
  return { chosen, others: all.filter((one) => one !== chosen) };
}
/** Tries the program of a place with new inputs, if it gave the recorded result: `trial`, see src/trial.js. */
export async function withTrial(records, one, runScript) {
  if (one?.made) one.trial = await tryNewInputs(records, one.lifted, one.made, runScript);
  return one;
}
// The right result of a small part says little about the script. Enough other inputs that agree say more.
const isSmall = (one) => one?.tried?.verdict === 'same' && !!elsewhereText(one.work) && !one.trial?.isEnough;
const bestOf = (all) => all.filter((one) => !one.against.length).sort(isBetter)[0];
async function judgeAll(records, runScript, first, limits) {
  const { others, plain } = first;
  const all = [];
  const places = [first, ...others.map((d) => ({ ...d, plain }))].slice(0, MOST);
  for (const [n, dispatch] of places.entries()) {
    const one = { ...(await judge(records, dispatch, runScript, { limits })), number: n + 1 };
    all.push(one);
    // What picks code inside of a program that is understood is a part of it.
    if (isEnough(one) || wasStopped()) break;
    // Each of a long trace takes a large part of the memory, so only the best one so far is kept.
    const best = bestOf(all);
    for (const other of all) if (other !== best) for (const name of LARGE) delete other[name];
  }
  return all;
}
// No number from memory picks code, or no program of such a place was seen to give the recorded result. A call that
// looks like a dispatcher by what it does is only a guess, so its program has to give that result.
async function byItsCalls(records, runScript, number, limits) {
  for (const place of doingLikeOne(records)) {
    const dispatch = dispatchFrom(place, records);
    if (!dispatch) continue;
    const one = await judge(records, dispatch, runScript, { limits });
    if (!one.against.length && one.tried?.verdict === 'same') return { ...one, number };
  }
  return null;
}

/**
 * How sure the reading is: { state, why, detail, compared, candidates }.
 *   checked   its program gives the recorded result, and the same as the script for enough other inputs, see
 *             src/trial.js
 *   differs   it gives the recorded result, and for another input something else than the script
 *   fits      it gives the recorded result, and too few other inputs say anything about it. `why` says how many
 *   fixed     the same, but nothing from outside went into it. That says little: a value that was worked into it by
 *             mistake would look like this too
 *   assumed   the same, but it rests on something that nothing proves: that it was so each time. Another input can show
 *             that it is not. `assumed` says what it is
 *   open      that could not be tried, `why` says what for. Or it could, but most of what the script did happened
 *             elsewhere, and too few other inputs say anything about it
 *   wrong     something speaks against it, and a person opened it all the same
 *   none      something speaks against every place
 * `compared` is what was held against the recording: `returned`, what the call gave, or `left`, what the script read
 * afterwards in its memory or in variables of the page.
 * `trial` counts the other inputs: how many were tried, gave the same, led to something nobody recorded, or say
 * nothing.
 * `unchanged` names inputs that no trial changed.
 * Only `assumed`, `differs`, `unchanged` and `detail`, here and of each candidate, can hold text of the page.
 */
export function readingOf({ chosen, others }) {
  const all = [...(chosen ? [chosen] : []), ...others].map((one) => ({
    kind: one.dispatch.kind,
    times: one.dispatch.count,
    opcodes: one.dispatch.opcodes.size,
    site: one.dispatch.site,
    number: one.number,
    dropped: one === chosen ? undefined : reasonOf(one),
    detail: one.tried?.detail,
  }));
  const candidates = all.sort((a, b) => a.number - b.number);
  if (!chosen)
    return { state: 'none', why: ['no place was found whose program gives what the script got'], candidates };
  const { tried, against, takesNothing, rests = [] } = chosen;
  const gave = chosen.lifted?.runs.some((r) => r.outputs.size && r.end !== undefined);
  const unknown = gave ? OTHER_THAN_LEFT : NO_ANSWER;
  const doubts = chosen.isAnswer === null ? [...chosen.doubts, unknown] : chosen.doubts;
  const says = (state, why) => ({ state, why, detail: tried?.detail, compared: tried?.compared, candidates });
  if (against.length) return says('wrong', against);
  // One that was not run, as in a page, rests on the same things.
  const assumed = rests.length ? { assumed: rests.slice(0, MOST_NAMED) } : {};
  if (tried.verdict !== 'same') return { ...says('open', doubts), ...assumed };
  const trial = trialText(chosen.trial);
  const more = { trial: countsOf(chosen.trial) };
  if (trial.differs)
    return { ...says('differs', [trial.why, tried.why, ...doubts]), ...more, ...assumed, differs: trial.differs };
  if (isSmall(chosen)) return { ...says('open', [...doubts, tried.why, trial.why]), ...more, ...assumed };
  if (rests.length) return { ...says('assumed', [RESTS, tried.why, trial.why, ...doubts]), ...more, ...assumed };
  // As a parameter of the program it is right for each choice. Where the program has none, the choice is in its code.
  const picked = chosen.trial?.isPicked ? [PICKED] : [];
  if (takesNothing && picked.length) return { ...says('open', [PICKED, tried.why, trial.why, ...doubts]), ...more };
  if (takesNothing) return says('fixed', [SAME_EACH_TIME, tried.why, ...doubts]);
  const state = chosen.trial?.isEnough ? 'checked' : 'fits';
  return {
    ...says(state, [tried.why, trial.why, ...picked, ...doubts]),
    ...more,
    ...(trial.unchanged.length && { unchanged: trial.unchanged }),
  };
}

// What the trial says: `why` never holds text of the page, the others can.
function trialText(trial) {
  const { differs, unchanged = [] } = trial ?? {};
  return {
    why: whyOf(trial),
    differs:
      differs &&
      `with ${differs.input} the script gives ${differs.script}, and the program ${differs.program}${differs.isUnused ? '. The program does not use that input' : ''}`,
    unchanged: unchanged.map(({ name, why }) => `${name}: ${why}`),
  };
}
const countsOf = (trial) =>
  trial?.tried
    ? { tried: trial.tried, same: trial.stayed, answers: trial.answers, left: trial.left, other: trial.beside }
    : undefined;
function whyOf(trial) {
  if (!trial) return ONLY_THAT;
  if (trial.why) return `${ONLY_THAT}: ${trial.why}`;
  const { tried, stayed, answers, left, differs, beside, largest } = trial;
  if (differs?.isUnused) return 'it does not use an input that decides about the result';
  // The script can also have changed what it took out of the memory of the VM.
  const orAfter = trial.isLeft ? `, ${BEHIND}` : '';
  if (differs) return `for ${differs.count} of ${tried} other inputs it gives something else than the script${orAfter}`;
  if (!tried) return 'nothing that it takes could be changed';
  const rest = [left && `${left} led to something nobody recorded`, beside && `${beside} say nothing`].filter(Boolean);
  const small = largest ? `. No number beyond ${largest} was tried, because it makes something that large` : '';
  const said = `for ${stayed} of ${tried} other inputs it gives the same as the script, ${answers} different answer${answers === 1 ? '' : 's'}${rest.map((r) => `, ${r}`).join('')}`;
  if (trial.isEnough) return said + small;
  if (stayed < LEAST) return `${said}. ${LEAST} would have to${small}`;
  const but = trial.isConstant
    ? 'every one gave the recorded answer'
    : 'a part of the input was changed in none of them';
  return `${said}. But ${but}${small}`;
}

const reasonOf = ({ against, doubts, tried }) =>
  against.join('; ') ||
  doubts.join('; ') ||
  (tried?.verdict === 'same' ? 'gives its result too, but less of the work happens in it' : 'less likely');

/** The error that no place stands. Its `reading` says the same in fields. */
export function noProgram(choice) {
  const reading = readingOf(choice);
  const places = reading.candidates.map(
    (c) => `${c.number}. ${c.site}, ${c.times} times, ${c.opcodes} numbers: ${c.dropped}`,
  );
  const text = `No program was found. These places pick code with numbers from memory, but: ${places.join('. ')}. To see one all the same, give its number as dispatcher`; // prettier-ignore
  return Object.assign(new Error(text), { reading });
}
