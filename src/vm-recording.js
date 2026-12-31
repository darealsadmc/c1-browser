// Opens a recording that holds every step of V8 (engine/v8/steps.h) and lifts the VM in it.
import fs from 'node:fs';
import { chooseVm, judge, noProgram, readingOf, withTrial } from './candidates.js';
import { explain } from './explain.js';
import { lift, unwatchedIn } from './lift.js';
import { saysStopped } from './limit.js';
import { moreWays } from './more-ways.js';
import { canRun, resultOf } from './run-script.js';
import { unwatchedNote } from './step-threads.js';
import { sourceOf, traceOf } from './step-traces.js';
import { callSitesText, doingLikeOne } from './call-sites.js';
import { TracedVm, dispatchOf } from './traced-vm.js';

const MOVED =
  'when the script ran again its VM stood at another place, so there is no copy of the program: instructions that never ran are missing'; // prettier-ignore

// Traces twice: the second time with a copy of the program, once it is known which bytecode reads it. `trace` runs
// the script and gives the records of its threads; `first` is what it gave before.
async function withProgram(trace, { dispatcher = 1, thread = 1, tag } = {}, first = undefined) {
  const threads = first ?? (await trace());
  const found = tag ?? (threads[thread - 1] && dispatchOf(threads[thread - 1], { which: dispatcher })?.fetch);
  if (!found) return threads;
  const again = await trace(found);
  // A script that does something else each time could have no VM in the second trace.
  const isThere = again[thread - 1] && dispatchOf(again[thread - 1], { which: dispatcher, fetch: tag });
  return isThere ? again : threads;
}

// The VM of a trace. Which place is its dispatcher is judged, unless a person said it: then it is only told what speaks
// against that one. `again(fetch)` traces with a copy of another program.
async function vmOf(records, { dispatcher, fetch, choices = new Map() }, again) {
  const runScript = canRun() ? resultOf : null;
  if (dispatcher !== undefined || fetch || choices.size) {
    const vm = new TracedVm(records, dispatcher ?? 1, fetch, choices);
    const chosen = await withTrial(records, await judge(records, vm.lifted.dispatch, runScript, vm), runScript);
    const reading = readingOf({ chosen: { ...chosen, number: dispatcher ?? 1 }, others: [] });
    return Object.assign(vm, { reading, trial: chosen.trial });
  }
  const choice = await chooseVm(records, runScript, dispatchOf(records));
  const { chosen, others } = choice;
  if (!chosen && others.length) {
    const error = noProgram(choice);
    const places = callSitesText(doingLikeOne(records));
    if (places) error.message += `. ${places}`;
    throw error;
  }
  const reading = chosen && readingOf(choice);
  // The copy in the trace is of the program of the first place.
  const isOther = chosen?.number > 1 && chosen.dispatch.fetch;
  const vm = (isOther && (await withItsProgram(chosen.dispatch, again))) || asTraced(records, chosen);
  return Object.assign(vm, { reading, trial: chosen?.trial, isWithoutCopy: isOther && vm.records === records });
}

const asTraced = (records, lifted) => new TracedVm(records, 1, undefined, undefined, lifted);

// The same place in a trace with a copy of the program it reads, or null: a loader can put the VM somewhere else in the
// source each time, and then no copy was made.
async function withItsProgram({ site, fetch }, again) {
  const records = await again(fetch);
  const found = records && dispatchOf(records, { fetch });
  const same = found && [found, ...found.others].find((d) => d.site === site);
  if (!same) return null;
  const lifted = lift(records, { dispatch: { ...same, plain: found.plain } });
  return lifted.steps.length ? asTraced(records, { lifted, explained: explain(lifted) }) : null;
}

// The same VM with the ways of other inputs, see src/more-ways.js. It says what was added, or why nothing was.
async function widened(vm) {
  if (!canRun()) return { vm, note: 'No more ways: the V8 test program is not here' };
  const trace = async (script) => (await withProgram((tag) => traceOf(script, tag)))[0];
  const { why, inputs, records, reading, trial, ...ready } = await moreWays(vm.trial, trace, resultOf);
  if (why) return { vm, note: `No more ways: ${why}` };
  const runs = ready.lifted.runs.length;
  const note = `The script ran again with ${inputs} other input${inputs === 1 ? '' : 's'}, and their ways are in the program. Run 1 of ${runs} is the recorded one`; // prettier-ignore
  return { vm: Object.assign(asTraced(records, ready), { reading, trial }), note };
}

// What is wrong with a trace explains why nothing was found in it, better than what speaks against each place.
async function telling(notes, job) {
  try {
    return await job();
  } catch (error) {
    if (notes.length) error.message = `${notes.join('. ')}. In the part that is there: ${error.message}`;
    throw error;
  }
}

// Writes the recording with every step of a script, and the program of its VM, to a file: what the VM view of the C1
// page opens. Only for the command line, since an agent may not say where a file goes. Gives its size.
export async function keepTrace(store, name, to) {
  const from = sourceOf(store, name, { keep: to });
  if (from.isRecorded)
    throw new Error('Name a script, as <session>:<script> or a .js file. A recording is a file already');
  await withProgram(from.trace);
  return fs.statSync(to).size;
}

// `hidden()` are the sites an agent may not see. What was opened last stays in memory.
// `alone` waits until no other browser of ours runs. `resolve(name)` gives { store, name } for a script of a recording
// that is not saved, see src/sessions.js.
export function vmOpener(store, hidden = () => [], alone = (job) => job(), resolve = (name) => ({ store, name })) {
  let last = null;
  // { key, threads, whole, isRecorded, for, until } of the last trace. `for` is the request it was made for, and
  // `until` the same when it ended soon after that one: following a payload and reading its VM need the same one.
  let traced = null;
  const stamp = (source) => (fs.existsSync(source) ? fs.statSync(source).mtimeMs : 0);
  // The browser that is open now goes on recording, and then its session is another one.
  const keyOf = (at, ...how) => JSON.stringify([at.store?.dir, at.name, stamp(at.name), ...how, hidden()]);
  // `once`: without a copy of the program, which needs a second run.
  // `until`: the request it is for, as traceRun() takes it, with a `key`. A whole trace does for it as well.
  const threadsOf = async (at, how, once, until) => {
    // Which place reads the program plays no part in the first run.
    const key = keyOf(at);
    const whole = JSON.stringify(how);
    const isEnough = !traced?.until || traced.until === until?.key;
    const known = traced?.key === key && isEnough ? traced : null;
    if (known && (once || known.whole === whole || known.isRecorded)) return known.threads;
    const first = known?.whole === undefined ? known?.threads : undefined;
    last = traced = null; // Two of them may not fit into memory
    const { trace, isRecorded } = sourceOf(at.store, at.name, { hidden: hidden(), alone, until });
    const threads = await (once || isRecorded ? (first ?? trace()) : withProgram(trace, how, first));
    const made = { for: until?.key, ...(threads.isCut && { until: until.key }) };
    traced = { key, threads, isRecorded, ...made, ...(!once && { whole }) };
    return threads;
  };
  const recordsOf = async (at, { thread = 1, dispatcher = 1, fetch, once, until } = {}) => {
    const threads = await threadsOf(at, { dispatcher, thread, tag: fetch }, once, until);
    if (!threads[thread - 1]) throw new Error(`Only ${threads.length} threads have steps`);
    return {
      records: threads[thread - 1],
      threads: threads.length,
      notes: threads.notes ?? [],
      browser: threads.browser,
      isCut: threads.isCut,
      isMet: traced.for === until?.key ? threads.isMet : undefined, // Else it was watched for another request
    };
  };
  // `layer` 2 is the VM that the program of the first one is, and so on; `run` says which run of it.
  // `ways`: with the ways of other inputs.
  const open = async (
    source,
    { dispatcher, thread = 1, layer = 1, run = 1, fetch, choices = new Map(), ways = false, until } = {},
  ) => {
    const at = resolve(source);
    const key = keyOf(at, dispatcher, thread, layer, layer > 1 ? run : 0, fetch, [...choices], ways);
    const isOpen = last?.key === key && (!last.until || last.until === until?.key);
    if (!isOpen) {
      const { records, threads, notes, browser, isCut } = await recordsOf(at, { thread, dispatcher, fetch, until });
      const again = async (tag) => (await recordsOf(at, { thread, fetch: tag, until })).records;
      const how = { dispatcher, fetch, choices: layer === 1 ? choices : undefined };
      let vm = await telling(notes, () => vmOf(records, how, again));
      const unwatched = unwatchedNote(records, unwatchedIn(records));
      const said = new Set([unwatched, ...notes].filter(Boolean));
      for (let n = 1; n < layer; n++) {
        const script = vm.inner(n === 1 ? run : 1);
        const trace = (tag) => traceOf(script, tag);
        const found = await withProgram(trace);
        found.notes.forEach((note) => said.add(note));
        const isLast = n + 1 === layer;
        const next = async (tag) => (await trace(tag))[0];
        vm = await telling(found.notes, () => vmOf(found[0], { choices: isLast ? choices : undefined }, next));
      }
      if (vm.isWithoutCopy) said.add(MOVED);
      if (ways) {
        const wider = await widened(vm);
        said.add(wider.note);
        vm = wider.vm;
      }
      vm = Object.assign(vm, { threads, browser, isCut, notes: [...said] });
      last = { key, vm, ...(isCut && { until: until.key }) };
    }
    return last.vm;
  };
  open.records = (source, how) => recordsOf(resolve(source), how);
  // Somebody ended the reading of the last one. Until this is called its part answers every question about it.
  open.forget = () => {
    if (!saysStopped(last?.vm.lifted.ended)) return false;
    last = traced = null;
    return true;
  };
  return open;
}
