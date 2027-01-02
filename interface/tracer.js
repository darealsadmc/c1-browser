// The VM of a recording that holds every step of V8: which one is open, at which step, and what the worker beside this
// page (vm-worker.js) says about it.
import { Latest } from './latest.js';

// dispatcher: 0 until the worker has chosen the best one.
const FIRST = { part: 'steps', n: 0, thread: 1, dispatcher: 0, choices: {}, against: 'last', pin: null, role: '', changed: false, opcode: '' }; // prettier-ignore
// What makes another place of the view for back and forward. The rest is how somebody looks at it.
const OF_PLACE = ['part', 'thread', 'dispatcher', 'n', 'role', 'opcode'];
/** In place of a role: the values of all of them. */
export const EVERY_SLOT = '*';
const ANSWERS = ['program', 'moment', 'course', 'cells', 'opcodes', 'sent', 'graph'];

/** The words over an error. Without a list of threads nobody got so far as to look for a program. */
export const faultTitle = (threads) => (threads ? 'No program found' : 'The steps cannot be read');

export class Tracer {
  now = { ...FIRST };
  threads = null; // [{ name, bytes }] once the recording was read
  meta = null; // What VmDesk.open gives
  error = '';
  stage = null; // { stage, done, all } while something takes long
  since = 0; // When it began
  range = null; // [from, to] of the steps in the picture, or null for all
  #make;
  #move;
  #later;
  #soon;
  #aim = null; // { n, address } of a row that was pressed, until what was there at step n is known
  #source;
  #worker = null;
  #waiting = new Map();
  #asked = 0;
  #opened = '';
  #stops = null; // Memory shared with the worker: how often somebody asked for an end

  #start;
  #end = () => {}; // Says that the lifting is over

  // make() starts the worker; later() draws the page again when that is no burden; start() is that of jobs.js;
  // move(change) makes a change that leads to another place; soon() draws what a person is waiting for.
  constructor(make, later, start = () => () => {}, move = (change) => change(), soon = later) {
    this.#soon = soon;
    this.#move = move;
    this.#start = start;
    this.#make = make;
    this.#later = later;
    const ask = ({ ask: what, ...question }) => this.ask(what, question);
    for (const name of ANSWERS) this[name] = new Latest(ask, soon);
  }

  // Another recording. Nothing is read before somebody looks at the view.
  forget(source) {
    this.#end();
    this.#worker?.terminate();
    this.#worker = null;
    this.#waiting.clear();
    this.#source = source;
    this.#opened = '';
    this.threads = this.meta = this.stage = this.range = null;
    this.error = '';
    this.now = { ...FIRST };
    this.#clear();
  }
  // A worker that computes hears nothing. Where this page may share memory with it (#shared), it finds the order
  // there and answers with what it has read. Otherwise, or when asked once more, it goes, and what it knew with it.
  stop() {
    if (this.#stops && this.threads && !Atomics.load(this.#stops, 0)) {
      Atomics.store(this.#stops, 0, 1);
      this.stage = { ...this.stage, stage: 'Stopping' };
      this.#later(0);
      return;
    }
    this.#end();
    this.#worker?.terminate();
    this.#worker = null;
    this.#waiting.clear();
    this.stage = this.threads = null;
    this.error = 'Stopped';
    this.#later(0);
  }
  again() {
    this.#opened = '';
    this.error = '';
    this.#later(0);
  }
  #clear() {
    this.#aim = null;
    for (const name of ANSWERS) this[name].forget();
  }

  ask(what, question = {}) {
    if (!this.#worker) {
      this.#worker = this.#make();
      this.#worker.onmessage = ({ data: { to, answer, ...stage } }) => {
        if (to) {
          this.#waiting.get(to)?.(answer);
          this.#waiting.delete(to);
        } else {
          this.stage = stage;
          this.#later(100);
        }
      };
      // Such as a file that is missing: then no question is ever answered.
      this.#worker.onerror = (e) => {
        this.error = `The worker did not start: ${e.message || 'a file of it is missing'}`;
        this.#later(0);
      };
      this.#stops = this.#shared();
      this.#worker.postMessage({ ask: 'begin', stops: this.#stops, ...this.#source });
    }
    return new Promise((answer) => {
      this.#waiting.set(++this.#asked, answer);
      this.#worker.postMessage({ ...question, ask: what, to: this.#asked });
    });
  }

  // Only pages that the browser keeps apart from all others may share memory.
  #shared() {
    return globalThis.crossOriginIsolated ? new Int32Array(new SharedArrayBuffer(4)) : null;
  }

  // An opcode of the open interpreter, as names are kept for it.
  handler(opcode) {
    return { kind: 'handler', ...this.meta.interpreter, opcode };
  }
  // isWalk: from one step to the next. Going back does not take each of them.
  set(more, isWalk = false) {
    if ('n' in more && more.n !== this.#aim?.n) this.#aim = null;
    const change = () => (this.now = { ...this.now, ...more });
    if (!isWalk && OF_PLACE.some((k) => k in more && more[k] !== this.now[k])) this.#move(change);
    else change();
    this.#soon(0);
  }
  get place() {
    return Object.fromEntries(OF_PLACE.map((k) => [k, this.now[k]]));
  }
  // Back at a place. What a person said about the values of another VM is not about this one.
  stand(place) {
    this.#aim = null;
    const isSame = place.thread === this.now.thread && place.dispatcher === this.now.dispatcher;
    this.now = { ...this.now, ...place, ...(!isSame && { choices: {}, pin: null, against: 'last' }) };
    this.#soon(0);
  }
  go(n, isWalk = false) {
    if (!this.meta || !Number.isInteger(n)) return;
    this.set({ n: Math.max(0, Math.min(this.meta.steps - 1, n)) }, isWalk);
  }
  // To the step before or after this one at the same address, in the same run.
  goSame(way) {
    const { before, after } = this.moment.data ?? {};
    const n = way < 0 ? before : after;
    if (n >= 0) this.go(n, true);
  }
  /** Where the program stands. A row that was pressed is it at once, and not only when the worker has answered. */
  get address() {
    const { n, address } = this.moment.data ?? {};
    return !this.#aim || n === this.#aim.n ? address : this.#aim.address;
  }
  async goAddress(address) {
    const aim = (this.#aim = { n: null, address });
    this.#soon(0);
    const { n } = await this.ask('next', { address, n: this.now.n });
    if (this.#aim !== aim) return; // Another step was chosen meanwhile
    this.#aim = Number.isInteger(n) ? { n, address } : null;
    if (this.#aim) this.go(n);
    else this.#soon(0);
  }
  // What a person says a value is. Everything is lifted again with it.
  say(slot, role) {
    const choices = { ...this.now.choices, [slot]: role };
    if (!role) delete choices[slot];
    this.set({ choices });
  }

  // Asks for everything the view needs that is not there yet.
  async want(wide) {
    const { thread, dispatcher, choices, n, against, pin } = this.now;
    const key = JSON.stringify([thread, dispatcher, choices]);
    if (this.#opened !== key) {
      this.#opened = key;
      await this.#open({ thread, dispatcher, choices: Object.entries(choices) }, key);
      return;
    }
    if (!this.meta) {
      if (!this.error && !(this.threads && !this.threads.length)) this.#later(1000); // The seconds go on
      return;
    }
    this.moment.want({ ask: 'moment', n, against: against === 'pin' ? (pin ?? 'last') : against });
    this.#wantPart(wide);
  }
  #wantPart(wide) {
    const { part, role } = this.now;
    const [from, to] = this.range ?? [0, this.meta.steps];
    this.course.want({ ask: 'course', from, to, wide: Math.max(50, Math.min(2000, wide)) });
    this.program.want({ ask: 'program', run: this.moment.data?.top ?? 1 });
    const chosen = role || this.meta.roles.find((r) => r.role === 'registers' || r.role === 'stack')?.slot;
    if (part === 'values' && chosen)
      this.cells.want({ ask: 'cells', slot: chosen, run: this.moment.data?.run ?? 1, wide: 160, from, to });
    if (part === 'graph') this.graph.want({ ask: 'graph', run: this.moment.data?.top ?? 1 });
    if (part === 'opcodes') this.opcodes.want({ ask: 'opcodes', run: this.moment.data?.top ?? 1 });
    if (part === 'sent') this.sent.want({ ask: 'sent' });
  }
  // From now on the place says which dispatcher was chosen, so going back does not choose again.
  #show(meta) {
    this.meta = meta;
    const { thread, choices } = this.now;
    this.now.dispatcher = meta.dispatcher;
    this.#opened = JSON.stringify([thread, meta.dispatcher, choices]);
  }
  async #open(question, key) {
    this.meta = null;
    this.range = null;
    this.error = '';
    this.since = Date.now();
    this.#clear();
    this.#end();
    const done = () => (this.stage?.all ? this.stage.done / this.stage.all : 0);
    this.#end = this.#start({ name: () => this.stage?.stage ?? 'Reading the steps', done, stop: () => this.stop() });
    const threads = await this.ask('threads');
    if (this.#opened !== key) return;
    if (threads.error) this.error = threads.error;
    else this.threads = threads;
    if (this.threads?.length && !this.error) {
      if (this.#stops) Atomics.store(this.#stops, 0, 0);
      const meta = await this.ask('open', question);
      if (this.#opened !== key) return;
      if (meta.error) this.error = meta.error;
      else this.#show(meta);
      if (this.meta && this.now.n >= this.meta.steps) this.now.n = 0;
    }
    this.#end();
    this.stage = null;
    this.#later(0);
  }
}
