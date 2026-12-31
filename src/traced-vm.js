// One VM in the records of a thread that has every step of V8 (engine/v8/steps.h): lifted, explained, and its code.
// It opens no file, so that the C1 page can do the same as the command line.
import { callSitesText, doingLikeOne } from './call-sites.js';
import { decompile } from './decompile.js';
import { explain } from './explain.js';
import { findDispatch, lift, unwatchedIn } from './lift.js';
import { mostReadText } from './most-read.js';
import { scriptOf } from './peel.js';
import { sentByCaller } from './sent-by-caller.js';
import { unwatchedNote } from './step-threads.js';
import { test } from './verdicts.js';
import { sentBy } from './vm-sent.js';
import { VmView } from './vm-view.js';

// The dispatcher of a trace. To find it, the whole trace is read once or twice, so it is kept as long as the trace.
const dispatchers = new WeakMap(); // Records -> Map of what was asked -> dispatcher or null
export function dispatchOf(records, { which = 1, fetch } = {}) {
  if (!dispatchers.has(records)) dispatchers.set(records, new Map());
  const known = dispatchers.get(records);
  const key = JSON.stringify([which, fetch]);
  if (!known.has(key)) known.set(key, findDispatch(records, { which, fetch }));
  return known.get(key);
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
  [
    unwatchedNote(records, unwatchedIn(records)),
    'No place was found where a number read from memory picks the code that runs next',
    ranText(records),
    mostReadText(records),
    callSitesText(doingLikeOne(records)),
  ]
    .filter(Boolean)
    .map((text) => text.replace(/\.$/, ''))
    .join('. ');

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
    this.made ??= new VmView(this.lifted, this.explained, { choices: this.choices, records: this.records });
    return this.made;
  }
  // What reached the browser, { handed, ended }, see src/vm-sent.js.
  get sent() {
    this.handed ??= sentBy(this.view, this.records);
    return this.handed;
  }
  // What the code around it sent of what it gave, see src/sent-by-caller.js.
  get around() {
    this.sentAround ??= sentByCaller(this.lifted, this.records);
    return this.sentAround;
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
