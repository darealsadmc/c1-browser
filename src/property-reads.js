// Values a page read from its storage by name: localStorage.id. No function runs there, so the counter of calls does
// not see it. The answers kept for a replay do (engine/answers.h): what they hold more than the counter was not a call.
import { ANSWER, AnswerReader, textOf } from './answers.js';
import { againOf, callsOf } from './counts.js';
import { Buffer } from './platform.js';

const API = 'Storage.getItem';
const LOOKED_AT = 2000; // kLookClosely in engine/api_calls.h: later calls do not say where they came from.
export const MOST_VALUES = 5000; // Different values of one place that are told one by one
const NONE = Buffer.alloc(0);
// Many reads come in one record. Each gets a number of its own between those of two records.
const PART = 2 ** -20;
export const isPart = (sequence) => !Number.isInteger(sequence);

/** How many reads gave a value that is not told, because their line had given too many others. */
export const onlyCounted = (items) => items.reduce((n, i) => (i.isRest ? n + callsOf(i) + againOf(i) : n), 0);

class Realm {
  reader = new AnswerReader();
  calls = new Set(); // Places that called getItem(), or whose read by name has a record of its own
  given = 0;
  called = 0; // Calls of getItem(), as far as the counter was written
  told = 0;
  sure = 0; // Of the reads by name, those that are known by their place
  places = new Map(); // Where a name was read: { values, rest }, with the numbers of the reads
}

const placeKey = ({ script, line, column }) => `${script}:${line}:${column}`;

export class PropertyReads {
  // Thread -> { realms, total, tells }: how often it called getItem(), and whether it writes reads by name down itself.
  #threads = new Map();

  #thread(at) {
    if (!this.#threads.has(at)) this.#threads.set(at, { realms: new Map(), total: 0 });
    return this.#threads.get(at);
  }
  #realm(at, realm) {
    const { realms } = this.#thread(at);
    if (!realms.has(realm)) realms.set(realm, new Realm());
    return realms.get(realm);
  }

  /** An ApiCall record. */
  call(at, realm, { api, name, stack, flags, total = 0 }) {
    if (`${api}.${name}` !== API) return;
    const thread = this.#thread(at);
    if (flags) thread.tells = true;
    thread.total = Math.max(thread.total, total);
    if (stack?.[0]) this.#realm(at, realm).calls.add(placeKey(stack[0]));
  }

  /** An AnswerText record: a long text, by the number that later answers use for it. */
  text(at, realm, { object, type, value }) {
    const isText = type === ANSWER.latin1 || type === ANSWER.utf16;
    this.#realm(at, realm).reader.text(object, type, (isText && value) || NONE);
  }

  /**
   * An Answers record. Returns what surely was no call: { id, place, count, value, first } for a value that is new at
   * its place, and { id, again } when only the number of a value told before grows. All values of a place after the
   * first MOST_VALUES are one more, with `isRest` and without a value. A run of equal answers can hold
   * calls and reads of other lines too, so it counts once. `first` is its number among the answers.
   */
  answers(at, realm, bytes, sequence) {
    const { total, tells } = this.#thread(at);
    if (tells) return [];
    const of = this.#realm(at, realm);
    const out = [];
    for (const run of of.reader.read(bytes)) {
      if (run.api !== API) continue;
      of.given += run.count;
      if (!run.place || total >= LOOKED_AT || of.calls.has(placeKey(run.place))) continue;
      of.sure++;
      out.push(this.#read(of, run, sequence + (out.length + 1) * PART));
    }
    return out;
  }
  #read(of, { place, kind, text, first }, id) {
    const where = placeKey(place);
    if (!of.places.has(where)) of.places.set(where, { values: new Map(), rest: undefined });
    const known = of.places.get(where);
    const value = text && textOf(kind, text);
    const isRest = known.values.size >= MOST_VALUES;
    const same = known.values.get(value) ?? (isRest ? known.rest : undefined);
    if (same) return { id: same, again: 1 };
    if (isRest) known.rest = id;
    else known.values.set(value, id);
    return { id, place, count: 1, first, ...(isRest ? { isRest } : { value }) };
  }

  /** The counter says how often getItem() was called since, or nothing when it was not. Returns new reads. */
  counted(at, realm, calls = 0) {
    const { realms, tells } = this.#threads.get(at) ?? {};
    const of = realms?.get(realm);
    if (!of || tells) return 0;
    of.called += calls;
    return this.#fresh(of, 0);
  }

  /**
   * The thread is over. `unsaid`: calls it had not counted in any realm. `counts` is false for an older browser, which
   * did not write the last numbers: then only reads known by their place count. Returns [realm, new reads].
   */
  end(at, { unsaid = 0, counts = true } = {}) {
    const thread = this.#threads.get(at);
    this.#threads.delete(at);
    if (thread?.tells) return [];
    const left = (of) => (counts ? this.#fresh(of, unsaid) : of.sure);
    return [...(thread?.realms ?? [])].map(([realm, of]) => [realm, left(of)]).filter(([, n]) => n);
  }

  #fresh(of, unsaid) {
    const n = Math.max(0, of.given - of.called - of.told - unsaid);
    of.told += n;
    return n;
  }
  get threads() {
    return [...this.#threads.keys()];
  }
}

const NAME = /^(?:[\p{ID_Start}$_][\p{ID_Continue}$\u200c\u200d]*)/u;
const QUOTED = /^\[?\s*(["'])((?:(?!\1)[^\\\n])*)\1\s*\]/;

/** The name that is read at this offset of a script, when it is written there: .id and ['id'], not [key]. */
export function nameAt(source, offset) {
  if (offset === undefined) return undefined;
  const text = source.slice(offset, offset + 1000);
  const [, , quoted] = QUOTED.exec(text) ?? [];
  if (quoted !== undefined) return quoted;
  const before = source.slice(Math.max(0, offset - 50), offset).trimEnd();
  if (text[0] === '.' || text.startsWith('?.')) return NAME.exec(text.replace(/^\??\.\s*/, ''))?.[0];
  return /[[(]$/.test(before) ? undefined : NAME.exec(text)?.[0];
}
