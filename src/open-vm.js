// A VM that the core in Rust lifted and keeps open: its place is chosen, its program tried, and then it is asked. What
// the core needs from outside is done here: scripts are run, and traces of more inputs are made.
import { wholeQuestion } from './core.js';
import { askCore, OpenCore } from './in-core.js';
import { Buffer } from './platform.js';
import { codesOf, stepsOf } from './shadow.js';
import { unwatchedNote } from './step-threads.js';
import { follow } from './taint.js';

/** What a value of a VM can be. A person can say it too. core/src/view/roles.rs has the same. */
export const ROLES =
  'position program stack registers variables memory output pointer counter key handlers unknown'.split(' ');

/**
 * Which opcode of `next` does what an opcode of `old` did, both as `shapes` of an OpenVm gives them. Sites number their
 * opcodes anew with every build, but what a handler does stays the same.
 * Gives { isSame, common, handlers: opcode of `old` -> { opcode } or { why } }. `why` says what is missing when it is
 * not sure.
 */
export function matchHandlers(old, next) {
  const question = Buffer.from(JSON.stringify([old, next]));
  const { answer, why } = askCore('same', question, Buffer.alloc(0), ['comparing two VMs']);
  if (!answer) throw new Error(why);
  const { handlers, ...rest } = JSON.parse(answer.toString());
  return { ...rest, handlers: new Map(handlers) };
}

/** Why there is no VM in a trace. `reading`: what was said of the places that were looked at, if there were any */
export class NoVm extends Error {
  constructor(why, reading) {
    super(why);
    this.reading = reading;
  }
}

const MOST_PLACES = 20; // That are tried for the one with the program that a person wants

// Does what the core asks for until it knows enough: { about, last }, the records of the last trace that it wanted.
async function answered(core, first, { runScript, trace }) {
  let said = first;
  let last;
  while (said.run !== undefined || said.trace !== undefined) {
    if (said.trace === undefined) {
      const how = {};
      said = core.ran(await runScript(said.run, how), how.why);
    } else {
      const records = await trace(said.trace);
      last = records;
      said = core.traced(wholeQuestion(records), stepsOf(records));
    }
  }
  return { about: said, last };
}

/**
 * The trace of one thread in the core, before anything is lifted.
 * `limits`: as those of wholeQuestion()
 */
export class OpenTrace {
  constructor(records, limits = {}) {
    this.records = records;
    this.limits = limits;
    this.core = new OpenCore();
    this.core.open(wholeQuestion(records, limits), stepsOf(records));
  }
  /** The place `which` that looks like the dispatcher of a VM, as in `about.dispatch`, or null */
  place(which) {
    return this.core.place(which);
  }
  /**
   * The VM in it. `which`: the place that a person wants, 1 for the one that is used the most. Else the best one is
   * chosen. `runScript(script, how)`: as resultOf() of src/run-script.js, or nothing where no script can run.
   * `choices`: what a person says that values are, a Map of slot -> role. `orFirst`: if something speaks against every
   * place, the first one is given all the same, and its reading says what.
   */
  async choose({ which = 0, runScript, choices = new Map(), orFirst = false } = {}) {
    const slotOf = (role) => [...choices].find(([, own]) => own === role)?.[0];
    const at = (n) => this.#chosen({ which: n, runScript, choices, orFirst, position: slotOf('position') });
    const program = slotOf('program');
    if (program === undefined) return at(which);
    for (let n = 1; n <= MOST_PLACES && this.place(n); n++) {
      const vm = await at(n).catch(() => null);
      if (vm?.about.runs.some((run) => run.program === program)) return vm;
    }
    throw new Error(`No code is picked with numbers from ${program}`);
  }
  async #chosen({ which, orFirst, ...how }) {
    const { runScript, choices, position } = how;
    const first = this.core.choose(which, { canRun: !!runScript, position });
    const { about } = await answered(this.core, first, { runScript });
    if (!about.none) return new OpenVm(this, about, { runScript, choices });
    if (!about.reading.candidates.length) throw new NoVm(this.#nothingAt(which || 1), about.reading);
    if (which) throw new Error('The dispatcher was found, but no instruction could be cut out');
    if (orFirst) return this.#chosen({ which: 1, ...how });
    const sites = this.core.ask('call sites text');
    throw new NoVm(sites ? `${about.none}. ${sites}` : about.none, about.reading);
  }
  #nothingAt(which) {
    if (this.limits.fetch) return 'No code is picked with what that bytecode reads';
    if (which > 1) return `There is no dispatcher ${which}`;
    return [
      unwatchedNote(this.records, new Map(this.core.ask('unwatched'))),
      'No place was found where a number read from memory picks the code that runs next',
      ranText(this.records),
      this.core.ask('most read text'),
      this.core.ask('call sites text'),
    ]
      .filter(Boolean)
      .map((text) => text.replace(/\.$/, ''))
      .join('. ');
  }
}

// How much there was to look at. A script that threw at once has one function and a few bytes of steps.
function ranText(records) {
  const functions = records.filter((r) => r.kind === 'FunctionCode').length;
  const bytes = records.reduce((n, r) => n + (r.kind === 'Steps' ? r.fields.value.length : 0), 0);
  return `The trace has ${functions} function${functions === 1 ? '' : 's'} and ${bytes} bytes of steps`;
}

/** One VM: what is known about it, and what can be asked. Runs count from 1, steps from 0. */
export class OpenVm {
  #trace;
  #runScript;
  #other = null;
  #known = new Map(); // Question -> answer, for those that are long to work out
  /** `about`: that of core/src/opened.rs */
  constructor(trace, about, { runScript, choices }) {
    this.#trace = trace;
    this.#runScript = runScript;
    this.about = about;
    this.choices = choices;
    if (choices.size) this.ask('says', [...choices]);
  }
  get records() {
    return this.#trace.records;
  }
  get reading() {
    return this.about.reading;
  }
  /** Whether it has to be opened again before it can answer */
  get isBroken() {
    return this.#trace.core.isBroken;
  }
  get runs() {
    return this.about.runs.length;
  }
  /** A question of core/src/view/asked.rs or core/src/opened.rs */
  ask(...asked) {
    return this.#trace.core.ask(...asked);
  }
  // The same once.
  #once(...asked) {
    const key = JSON.stringify(asked);
    if (!this.#known.has(key)) this.#known.set(key, this.ask(...asked));
    return this.#known.get(key);
  }
  // Questions about a run take a second recording of the same VM: it tells constants from inputs.
  #ofRun(what, run, other, ...more) {
    if (run > this.runs) throw new Error(`The VM ran ${this.runs} times`);
    this.#take(other);
    return this.#once(what, run - 1, !!other, ...more);
  }
  #take(other) {
    if (!other || this.#other === other) return;
    this.#trace.core.like(wholeQuestion(other), stepsOf(other));
    this.#other = other;
    this.#known.clear();
  }

  /** The program of a run: its code, and what was found out about it, see core/src/view/code.rs */
  code(run, other = null) {
    return this.#ofRun('code', run, other);
  }
  /** The same as a script that starts it: { source, unknown, params }, see core/src/view/code.rs */
  script(run, other = null) {
    return this.#ofRun('script', run, other);
  }
  /** What it is made of, for whoever knows what it should be: see core/src/view/inside.rs */
  inside(run, other = null) {
    return this.#ofRun('inside', run, other);
  }
  /** What each opcode does as formulas, see the same file */
  get formulas() {
    return this.#once('formulas');
  }
  /** Its instructions as rows, see core/src/view/listing.rs */
  rows(run, other = null) {
    return this.#ofRun('rows', run, other);
  }
  /** What each opcode does, or only one of them, see core/src/view/opcodes.rs */
  opcodes(run, other = null, opcode = undefined) {
    return this.#ofRun('opcodes', run, other, ...(opcode === undefined ? [] : [String(opcode)]));
  }
  /** What it looks like: { purpose, reasons, uses } */
  purpose(run, other = null) {
    return this.#ofRun('purpose', run, other);
  }
  graph(run) {
    return this.#ofRun('graph', run, null);
  }
  /** The code of a run as a script, if that code is an interpreter with a program of its own. */
  inner(run) {
    const { inner } = this.code(run);
    if (!inner) throw new Error('The program of this VM is no VM itself');
    const { source, unknown } = inner;
    if (unknown.length) throw new Error(`Not in the recording, so the inner VM cannot run: ${unknown.slice(0, 5).join('; ')}`); // prettier-ignore
    return source;
  }
  /** Whether it is a VM at all, and why: { verdict, why } */
  isVm(other = null) {
    this.#take(other);
    return this.#once('is vm', !!other);
  }
  /** What another recording says of each opcode */
  testOn(other) {
    this.#take(other);
    return this.#once('tested');
  }
  /** The opcodes that ran, and for the explained ones what they do in a form that another build of it has too */
  get shapes() {
    return this.#once('shapes');
  }
  /** What the code around it sent of what it gave */
  get around() {
    return this.#once('sent around');
  }
  /** Functions that ran and that nobody watched: Map of name -> how often */
  get unwatched() {
    return new Map(this.ask('unwatched'));
  }
  /** Calls that look like the one which runs the handlers */
  get callSites() {
    return this.#once('call sites');
  }
  get meta() {
    return this.#once('meta');
  }
  /** The steps that were going on at these steps of V8, null where other code ran */
  goingOn(all) {
    return this.ask('going on', all);
  }
  /**
   * Who gave a cell its value, if no instruction of the VM did: { code, isCertain, why }. `code` is the function, null
   * if nobody who was seen did, as with a literal, and undefined if that is not known. The first question reads the
   * whole trace once more.
   */
  putBy(slot, step) {
    const put = this.ask('put by', slot, step);
    return put ? { ...put, code: put.code ? this.functionOf(put) : put.code } : undefined;
  }
  /** The instructions that ran in these steps of V8: Map of run -> Map of address -> how often */
  instructionsIn(steps) {
    return new Map(this.ask('ran in', [...steps]).map(([run, all]) => [run, new Map(all)]));
  }
  addressOf(step) {
    return step === null ? null : this.ask('address', step);
  }
  /**
   * What reached the browser, { handed, ended }: `ended` in words when the trace was too much to follow to its end.
   * `handed` is [{ to, argument, path, step, address, pieces: [{ text, from: [{ name, how, steps }] }] }]. `step` was
   * going on in the VM then, or it is null if other code of the page sent it. `steps` of the VM made this reading.
   */
  get sent() {
    this.handed ??= sentBy(this, this.records);
    return this.handed;
  }
  /** { script, name, start, end } of the function with a place that picks code */
  functionOf({ code }) {
    return [...codesOf(this.records).values()].find((one) => one.number === code);
  }
  /** The text of the script with the interpreter, and where its function begins in there, or nothing */
  get interpreter() {
    const code = this.functionOf(this.about.dispatch);
    const isIts = (r) => r.kind === 'ScriptCompiled' && (r.fields.script ?? code?.script) === code?.script;
    const text = this.records.find(isIts)?.fields.source;
    return code && typeof text === 'string' ? { text, start: code.start } : undefined;
  }
  /**
   * The same VM with the ways of other inputs. `trace(script)` gives the records of its thread. `about.inputs` says how
   * many there are, or `about.notWider` why there are none.
   */
  async widened(trace) {
    const { core } = this.#trace;
    const how = { runScript: this.#runScript, trace };
    const { about, last } = await answered(core, core.widen(), how);
    if (about.notWider) return Object.assign(this, { about });
    return new OpenVm({ core, records: last }, about, { ...how, choices: new Map() });
  }
}

export function sentBy(vm, records, limits) {
  const { handed, read, ended } = follow(records, undefined, { limits });
  const all = [...new Set([...handed.map(({ step }) => step), ...[...read.values()].flatMap((at) => [...at])])];
  const steps = vm.goingOn(all);
  const stepAt = new Map(all.map((at, n) => [at, steps[n]]));
  const madeAt = (name) => [...(read.get(name) ?? [])].map((at) => stepAt.get(at)).filter((n) => n !== null);
  const said = handed.map(({ step, to, argument, path, pieces }) => ({
    to,
    argument,
    path,
    step: stepAt.get(step),
    address: vm.addressOf(stepAt.get(step)),
    pieces: pieces.map(({ text, from }) => ({
      text,
      from: [...from].map(([name, how]) => ({ name, how, steps: madeAt(name) })),
    })),
  }));
  return { handed: said, ended };
}
