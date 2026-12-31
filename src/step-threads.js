// Sorts the records of a trace with every step of V8 by thread, and keeps only what the lifting reads.
import { endsEarly } from './call-trace.js';
import { HiddenPlaces } from './hidden-places.js';
import { buildOf, doubtOf } from './trace-build.js';

const NEEDED = new Set(['FunctionCode', 'Steps', 'ContextNames', 'Program', 'ScriptCompiled', 'Build']);

// Said with everything that is read out of such a trace, so that nobody takes a part for the whole.
const ENDS_EARLY =
  'the trace reached the length it may have and ends there: everything here is at least, and what ran later is missing';
// The records of each thread that has steps, the one with the most first. `notes` says what is wrong with them.
export class Threads {
  #threads = new Map();
  #places;
  #realms = [];
  #room;
  /** `room`: why the trace could not be longer, in words. Only who had it written knows that. */
  constructor(hidden, room) {
    this.#room = room ? `. It could have ${room}` : '';
    this.#places = new HiddenPlaces(hidden);
  }
  take(r) {
    if (r.kind === 'StreamBegin' || r.kind === 'RealmBegin') this.#places.began(r);
    if (r.kind === 'RealmBegin') {
      this.#places.add(r.process, r.fields, r.time);
      this.#realms.push(r.fields);
    }
    if (!NEEDED.has(r.kind)) return;
    const key = `${r.process}:${r.stream}`;
    if (!this.#threads.has(key)) this.#threads.set(key, { records: [], size: 0 });
    const t = this.#threads.get(key);
    t.records.push(r);
    if (r.kind === 'Steps') t.size += r.fields.value.length;
  }
  get hasSteps() {
    return [...this.#threads.values()].some((t) => t.size);
  }
  sorted() {
    // Only now every page is known. The record of one can stand behind those of a frame in it.
    if (this.#realms.some((realm) => this.#places.isOut(realm)))
      throw new Error(
        'This recording holds a private window or a site that is hidden from agents, or a place of an unknown site',
      );
    const found = [...this.#threads.values()].filter((t) => t.size).sort((a, b) => b.size - a.size);
    if (!found.length)
      throw new Error(
        'This recording has no steps of V8. Name a script of it as well, and it runs again offline with every step written down. payload names the script that made a request, scripts lists them all',
      );
    const isCut = found.some(({ records }) => endsEarly(records));
    const builds = found.map(({ records }) => buildOf(records));
    const doubts = new Set(builds.map(doubtOf).filter(Boolean));
    return Object.assign(
      found.map((t) => t.records),
      { notes: [...(isCut ? [ENDS_EARLY + this.#room] : []), ...doubts], build: builds[0] },
    );
  }
}
