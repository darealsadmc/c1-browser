// What takes longer than a second says in the last line what it does, how far it is and for how long, and can be
// stopped where the work lets go of itself.
import { el } from './format.js';

const QUIET = 1000; // Milliseconds before anything is said
const TICK = 500;
// What the worker of the recording does for each question. Those that are not here are quick.
const WORDS = {
  search: 'Searching the recording',
  loadRuns: 'Reading the other recording',
  compareRuns: 'Comparing two runs',
  runs: 'Looking for runs',
  scripts: 'Sorting the scripts',
  stacks: 'Sorting the call stacks',
  graph: 'Drawing the call graph',
  surfaces: 'Following the readings',
  ends: 'Following the readings',
  flows: 'Following the values of a request',
  fields: 'Reading a field of every request',
  digests: 'Digesting the scripts',
  binding: 'Parsing the script',
  places: 'Parsing the script',
  behind: 'Looking what is behind the site',
  names: 'Reading names',
};

export class Jobs {
  #box;
  #open = new Map(); // number -> { name, since, done, stop }
  #count = 0;
  #timer;
  constructor(box) {
    this.#box = box;
  }

  /**
   * Something began. `name` and `done`, a part from 0 to 1, can be functions; `stop` ends it, if it can be ended.
   * Gives the function to call when it is over.
   */
  start({ name, done, stop }) {
    const id = ++this.#count;
    this.#open.set(id, { name, done, stop, since: Date.now() });
    this.#timer ??= setInterval(() => this.#draw(), TICK);
    return () => {
      if (this.#open.delete(id)) this.#draw();
    };
  }
  /** The same for a question to the worker. */
  ask(question, more) {
    return this.start({ name: WORDS[question.ask] ?? 'Reading the recording', ...more });
  }
  clear() {
    this.#open.clear();
    this.#draw();
  }

  #draw() {
    if (!this.#open.size) {
      clearInterval(this.#timer);
      this.#timer = undefined;
    }
    const now = Date.now();
    const slow = [...this.#open.values()].filter((j) => now - j.since >= QUIET);
    this.#box.hidden = !slow.length;
    if (!slow.length) return;
    // The worker answers one question after the other, so the oldest is the one it works on.
    const [first] = slow;
    const valueOf = (x) => (typeof x === 'function' ? x() : x);
    const done = valueOf(first.done);
    const words = [
      valueOf(first.name),
      done > 0 && `${Math.round(done * 100)} %`,
      `${Math.round((now - first.since) / 1000)} s`,
      slow.length > 1 && `${slow.length - 1} waiting`,
    ];
    const text = words.filter(Boolean).join('  ');
    // The button stays the same element, else a press could miss it.
    if (this.#box.dataset.job !== String(first.since)) {
      this.#box.dataset.job = first.since;
      this.#box.replaceChildren(
        el('span', { class: 'cut' }),
        ...(first.stop ? [el('button', { type: 'button', class: 'plain', onclick: first.stop }, 'Stop')] : []),
      );
    }
    this.#box.firstChild.textContent = text;
  }
}
