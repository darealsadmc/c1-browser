// Sorts the records of a trace with every step of V8 by thread, and keeps only what the lifting reads.
import { endsEarly } from './call-trace.js';
import { HiddenPlaces } from './hidden-places.js';
import { buildOf, doubtOf } from './trace-build.js';

const NEEDED = new Set(['FunctionCode', 'Steps', 'ContextNames', 'Program', 'ScriptCompiled', 'Build']);

// Said with everything that is read out of such a trace, so that nobody takes a part for the whole.
const ENDS_EARLY =
  'the trace reached the length it may have and ends there: everything here is at least, and what ran later is missing';
const TORN =
  'records of the steps were lost while they were written: everything here is at least, and what ran behind them is missing';
// What a trace lacks because functions of the page ran without being watched. `unwatched`: script:start -> how often,
// as src/shadow.js counts it. What ran often can be the interpreter itself.
const OFTEN = 100;
const times = (n) => (n === 1 ? 'once' : `${n} times`);
export function unwatchedNote(records, unwatched) {
  if (!unwatched?.size) return null;
  const sizes = new Map();
  for (const { kind, fields } of records)
    if (kind === 'ScriptCompiled') sizes.set(String(fields.script), fields.source?.length);
  const scripts = Map.groupBy(unwatched, ([about]) => about.split(':')[0]);
  const calls = (list) => list.reduce((sum, [, count]) => sum + count, 0);
  const [[script, functions], ...others] = [...scripts].sort((a, b) => calls(b[1]) - calls(a[1]));
  const size = sizes.get(script) === undefined ? '' : ` (${sizes.get(script)} characters)`;
  const more = others.length ? `, and functions of ${others.length} other scripts` : '';
  const isLarge = calls([...unwatched]) >= OFTEN;
  return `${isLarge ? 'NOT WHOLE: ' : ''}functions of script ${script}${size} ran ${times(calls(functions))} without being watched${more}. What they did is missing, and what they were given can have changed${isLarge ? '. If the interpreter is among them, this says little about the VM: watch every script' : ''}`;
}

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
    // Each piece goes on where the one before it ended, so nothing can be read behind one that is lost.
    if (r.kind === 'Steps') t.isTorn ||= !r.fields.value;
    if (r.kind === 'Steps' && t.isTorn) return;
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
    const isTorn = found.some((t) => t.isTorn);
    const isCut = found.some(({ records }) => endsEarly(records));
    const builds = found.map(({ records }) => buildOf(records));
    const doubts = new Set(builds.map(doubtOf).filter(Boolean));
    return Object.assign(
      found.map((t) => t.records),
      { notes: [...(isCut ? [ENDS_EARLY + this.#room] : []), ...(isTorn ? [TORN] : []), ...doubts], build: builds[0] },
    );
  }
}
