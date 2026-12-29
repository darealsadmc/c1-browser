// Opens a recording that holds every step of V8 (engine/v8/steps.h) and lifts the VM in it.
import fs from 'node:fs';
import { chooseVm, judge, noProgram, readingOf } from './candidates.js';
import { decompile } from './decompile.js';
import { explain } from './explain.js';
import { findDispatch, lift } from './lift.js';
import { mostReadText } from './most-read.js';
import { scriptOf } from './peel.js';
import { canRun, resultOf } from './run-script.js';
import { sourceOf, traceOf } from './step-traces.js';
import { test } from './verdicts.js';
import { sentBy } from './vm-sent.js';
import { VmView } from './vm-view.js';

// The dispatcher of a trace. To find it, the whole trace is read once or twice, so it is kept as long as the trace.
const dispatchers = new WeakMap(); // Records -> Map of what was asked -> dispatcher or null
function dispatchOf(records, { which = 1, fetch } = {}) {
  if (!dispatchers.has(records)) dispatchers.set(records, new Map());
  const known = dispatchers.get(records);
  const key = JSON.stringify([which, fetch]);
  if (!known.has(key)) known.set(key, findDispatch(records, { which, fetch }));
  return known.get(key);
}

// Traces twice: the second time with a copy of the program, once it is known which bytecode reads it. `trace` runs
// the script and gives the records of its threads.
async function withProgram(trace, { dispatcher = 1, thread = 1, tag } = {}) {
  const threads = await trace();
  const found = tag ?? (threads[thread - 1] && dispatchOf(threads[thread - 1], { which: dispatcher })?.fetch);
  if (!found) return threads;
  const again = await trace(found);
  // A script that does something else each time could have no VM in the second trace.
  const isThere = again[thread - 1] && dispatchOf(again[thread - 1], { which: dispatcher, fetch: tag });
  return isThere ? again : threads;
}

// The dispatcher that reads its opcodes from one object, `#17`.
const MOST_DISPATCHERS = 20;
function dispatcherOf(records, slot) {
  for (let which = 1; which <= MOST_DISPATCHERS; which++) {
    const dispatch = dispatchOf(records, { which });
    if (!dispatch) break;
    const { runs } = lift(records, { dispatch, formulas: 0 });
    if (runs.some((run) => `#${run.program}` === slot)) return dispatch;
  }
  throw new Error(`No code is picked with numbers from ${slot}`);
}

// How much there was to look at. A script that threw at once has one function and a few bytes of steps.
function ranText(records) {
  const functions = records.filter((r) => r.kind === 'FunctionCode').length;
  const bytes = records.reduce((n, r) => n + (r.kind === 'Steps' ? r.fields.value.length : 0), 0);
  return `The trace has ${functions} function${functions === 1 ? '' : 's'} and ${bytes} bytes of steps`;
}

const nothingFound = (records) =>
  `No place was found where a number read from memory picks the code that runs next. ${ranText(records)}. ${mostReadText(records)}`;

// One VM of a trace: what was lifted, what explains it, and the code of each run.
export class TracedVm {
  #codes = new Map();
  #like = null;
  constructor(records, which, fetch, choices = new Map(), ready = null) {
    this.records = records;
    this.choices = choices;
    // Lifted already when the dispatcher was chosen, see src/candidates.js.
    if (ready) {
      ({ lifted: this.lifted, explained: this.explained } = ready);
      return;
    }
    const chosen = [...choices].find(([, role]) => role === 'program');
    const dispatch = chosen ? dispatcherOf(records, chosen[0]) : dispatchOf(records, { which, fetch });
    if (!dispatch && fetch) throw new Error('No code is picked with what that bytecode reads');
    if (!dispatch && which > 1) throw new Error(`There is no dispatcher ${which}`);
    if (!dispatch) throw new Error(nothingFound(records));
    const [position] = [...choices].find(([, role]) => role === 'position') ?? [];
    this.lifted = lift(records, { dispatch, position });
    if (!this.lifted.steps.length) throw new Error('The dispatcher was found, but no instruction could be cut out');
    this.explained = explain(this.lifted);
  }
  get runs() {
    return this.lifted.runs.length;
  }
  // What it held at every step, for a view.
  get view() {
    this.made ??= new VmView(this.lifted, this.explained, { choices: this.choices });
    return this.made;
  }
  // What reached the browser, see src/vm-sent.js.
  get sent() {
    this.handed ??= sentBy(this.view, this.records);
    return this.handed;
  }
  // `run` counts from 1. With another recording of the same VM, its constants can be told from its inputs.
  code(run, other = null) {
    if (run > this.runs) throw new Error(`The VM ran ${this.runs} times`);
    const key = `${run} ${other ? 'both' : ''}`;
    if (other !== this.other) this.#codes.clear();
    this.other = other;
    const others = other ? [this.like(other)] : [];
    if (!this.#codes.has(key)) this.#codes.set(key, decompile(this.lifted, this.explained, { run: run - 1, others }));
    return this.#codes.get(key);
  }
  // Another recording, lifted with the names of this one.
  like(other) {
    if (this.#like?.other !== other) this.#like = { other, lifted: lift(other, { like: this.lifted }) };
    return this.#like.lifted;
  }
  // The code of a run as a script, if that code is an interpreter with a program of its own.
  inner(run) {
    const made = this.code(run);
    if (!made.isInterpreter) throw new Error('The program of this VM is no VM itself');
    const { source, unknown } = scriptOf(made, this.lifted.globals);
    if (unknown.length) throw new Error(`Not in the recording, so the inner VM cannot run: ${unknown.slice(0, 5).join('; ')}`); // prettier-ignore
    return source;
  }
  testOn(other) {
    return test(this.explained, this.lifted, [this.like(other)]);
  }
}

// The VM of a trace. Which place is its dispatcher is judged, unless a person said it: then it is only told what speaks
// against that one. `again(fetch)` traces with a copy of another program.
async function vmOf(records, { dispatcher, fetch, choices = new Map() }, again) {
  const runScript = canRun() ? resultOf : null;
  if (dispatcher !== undefined || fetch || choices.size) {
    const vm = new TracedVm(records, dispatcher ?? 1, fetch, choices);
    const chosen = await judge(records, vm.lifted.dispatch, runScript, vm);
    return Object.assign(vm, { reading: readingOf({ chosen: { ...chosen, number: dispatcher ?? 1 }, others: [] }) });
  }
  const choice = await chooseVm(records, runScript, dispatchOf(records));
  const { chosen, others } = choice;
  if (!chosen && others.length) throw noProgram(choice);
  const reading = chosen && readingOf(choice);
  const { fetch: tag } = chosen?.dispatch ?? {};
  // The copy in the trace is of the program of the first place.
  const isOther = chosen && chosen.number > 1 && tag;
  const vm = isOther
    ? new TracedVm(await again(tag), chosen.number, tag)
    : new TracedVm(records, 1, undefined, undefined, chosen);
  return Object.assign(vm, { reading });
}

// `hidden()` are the sites an agent may not see. What was opened last stays in memory.
// `alone` waits until no other browser of ours runs. `resolve(name)` gives { store, name } for a script of a recording
// that is not saved, see src/sessions.js.
export function vmOpener(store, hidden = () => [], alone = (job) => job(), resolve = (name) => ({ store, name })) {
  let last = null;
  let traced = null; // { key, threads } of the last trace: following a payload and reading its VM need the same one
  const stamp = (source) => (fs.existsSync(source) ? fs.statSync(source).mtimeMs : 0);
  // The browser that is open now goes on recording, and then its session is another one.
  const keyOf = (at, ...how) => JSON.stringify([at.store?.dir, at.name, stamp(at.name), ...how, hidden()]);
  const threadsOf = async (at, how) => {
    const key = keyOf(at, how);
    if (traced?.key === key) return traced.threads;
    last = traced = null; // Two of them may not fit into memory
    const from = sourceOf(at.store, at.name, { hidden: hidden(), alone });
    const threads = await (from.isRecorded ? from.trace() : withProgram(from.trace, how));
    traced = { key, threads };
    return threads;
  };
  const recordsOf = async (at, { thread = 1, dispatcher = 1, fetch } = {}) => {
    const threads = await threadsOf(at, { dispatcher, thread, tag: fetch });
    if (!threads[thread - 1]) throw new Error(`Only ${threads.length} threads have steps`);
    return { records: threads[thread - 1], threads: threads.length, notes: threads.notes ?? [] };
  };
  // `layer` 2 is the VM that the program of the first one is, and so on; `run` says which run of it.
  const open = async (source, { dispatcher, thread = 1, layer = 1, run = 1, fetch, choices = new Map() } = {}) => {
    const at = resolve(source);
    const key = keyOf(at, dispatcher, thread, layer, layer > 1 ? run : 0, fetch, [...choices]);
    if (last?.key !== key) {
      const { records, threads, notes } = await recordsOf(at, { thread, dispatcher, fetch });
      const again = async (tag) => (await recordsOf(at, { thread, fetch: tag })).records;
      const how = { dispatcher, fetch, choices: layer === 1 ? choices : undefined };
      let vm = await vmOf(records, how, again);
      const said = new Set(notes);
      for (let n = 1; n < layer; n++) {
        const script = vm.inner(n === 1 ? run : 1);
        const trace = (tag) => traceOf(script, tag);
        const found = await withProgram(trace);
        found.notes.forEach((note) => said.add(note));
        const isLast = n + 1 === layer;
        vm = await vmOf(found[0], { choices: isLast ? choices : undefined }, async (tag) => (await trace(tag))[0]);
      }
      last = { key, vm: Object.assign(vm, { threads, notes: [...said] }) };
    }
    return last.vm;
  };
  open.records = (source, how) => recordsOf(resolve(source), how);
  return open;
}
