// What people and agents called functions and VM handlers, and what they marked: the copy of the store that the
// tools leave in the profile, and the lines this page added that they have not taken yet. See src/known-names.js for
// what counts.
import { KnownNames } from './known-names.js';
import { readNameLines } from './name-lines.js';
import { request } from './platform.js';

const BY = 'C1 page';
const PAUSE = 3000; // An agent can give a name at any time

// Both lists together, each entry once.
const together = (kept = [], fresh = []) => {
  const ids = new Set(kept.map((e) => e.id));
  return [...kept, ...fresh.filter((e) => !ids.has(e.id))].sort((a, b) => (a.created < b.created ? -1 : 1));
};

export class Names {
  error = '';
  marks = []; // As they were written; a new list when there is something new. See marks.js
  #ask;
  #later;
  #known = new KnownNames({ names: [], checks: [] });
  #as = ''; // Both files as they were read
  #at = 0;
  #last = 0; // The time of the newest entry
  // later() draws the page again
  constructor(later, ask = request) {
    this.#later = later;
    this.#ask = ask;
  }

  /** The name that counts for { kind, script, start, end | opcode }, or undefined. */
  of(thing) {
    return this.#known.of(thing);
  }

  /** All names of a script, by the digest of its text: one for each thing. */
  ofScript(digest) {
    return this.#known.all().filter((n) => n.script === digest);
  }
  get hasFunctions() {
    return this.#known.all().some((n) => n.kind === 'function');
  }
  /** Another one when there is something new. */
  get known() {
    return this.#known;
  }

  // Reads again when that was some time ago.
  want() {
    if (Date.now() - this.#at < PAUSE) return;
    this.#at = Date.now();
    this.#read();
  }
  async #read() {
    const [kept, added] = await Promise.all(['names', 'names/new'].map((q) => this.#ask(q, 'text').catch(() => '')));
    if (this.#as === `${kept}\n${added}`) return;
    this.#as = `${kept}\n${added}`;
    const fresh = readNameLines(added);
    let store = {};
    try {
      store = JSON.parse(kept || '{}');
    } catch {
      this.error = 'C1 names.json cannot be read';
    }
    const names = together(store.names, fresh.names);
    const checks = together(store.checks, fresh.checks);
    this.#known = new KnownNames({ names, checks });
    this.marks = together(store.marks, fresh.marks);
    for (const { created } of [...names, ...checks, ...this.marks])
      this.#last = Math.max(this.#last, Date.parse(created) || 0);
    this.#later(0);
  }

  // All give false when the browser did not take it; `error` says why.
  name(thing, name, note = '') {
    return this.#add({ do: 'name', ...thing, name, ...(note && { note }), refs: [] });
  }
  check(of, agrees, why = '') {
    return this.#add({ do: 'check', of, agrees, ...(why && { why }) });
  }
  /** on: see src/name-lines.js. Neither colour nor text takes the mark away. */
  mark(on, color, text, about) {
    return this.#add({ do: 'mark', on, color, text, about });
  }
  // Later than all that is known: two entries of one millisecond would be sorted by their random ids, so the first of
  // two answers could count.
  #now() {
    this.#last = Math.max(Date.now(), this.#last + 1);
    return new Date(this.#last).toISOString();
  }
  // A browser that is older than this page does not know the question either.
  async #whyNot({ message }) {
    const isKnown = await this.#ask('names/new', 'text').then(
      () => true,
      () => false,
    );
    return isKnown ? message : 'this build of the browser has no place for names and marks';
  }
  async #add(entry) {
    const line = { id: crypto.randomUUID(), ...entry, by: BY, created: this.#now() };
    try {
      await this.#ask(`names/${encodeURIComponent(JSON.stringify(line))}`);
      this.error = '';
    } catch (e) {
      this.error = `Not kept: ${await this.#whyNot(e)}`;
      this.#later(0);
      return false;
    }
    await this.#read();
    return true;
  }
}
