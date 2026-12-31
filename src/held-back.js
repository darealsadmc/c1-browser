// Which saved sessions may be shown as they are. The rows of one with a hidden site stay out of sight (asker.js), so an
// answer about it is taken from its recording, where each thing has its place again, or is refused.
import { REFUSED } from './asker.js';
import { hidesSites, isOut, NOBODY_KNOWN, PRIVATE, sitesOf } from './hidden-places.js';
import { filesOf } from './opened.js';

const EARLIER =
  'was saved before C1 wrote down whose each thing in a session is, and a site is hidden from agents now. ';

const LEFT = 'of a private window or a site the person has hidden from agents, or nothing says whose they are';
const NOWHERE = 'on a script or an event that no saved session has, so nothing says whether it is of a hidden site';
/**
 * How many were left out of a list, for its answer. `nowhere`: how many more, because no saved session has the thing.
 */
export const leftOut = (n, nowhere = 0) => ({
  ...(n && { left_out: n, left_out_are: LEFT }),
  ...(nowhere && { in_no_session: nowhere, in_no_session_are: NOWHERE }),
});
const SESSIONS =
  'saved sessions not looked through, or only in part: they hold a private window, something the person has hidden from ' +
  'agents or of which nobody knows whose it is, or were saved before C1 wrote that down. What is sought can be in them';

const PARTLY = 'This recording holds private windows or sites the person has hidden from agents';

export class HeldBack {
  #store;
  #hidden;
  /** `hidden()` are the sites as the person wrote them. */
  constructor(store, hidden) {
    this.#store = store;
    this.#hidden = hidden;
  }

  /** Whose everything in a session is. Undefined when it was saved before that was written down. */
  placesOf(instance) {
    const [row] = this.#store.all('SELECT places FROM instances WHERE id=?', Number(instance));
    return row?.places ? JSON.parse(row.places) : undefined;
  }
  /** Whether its rows cannot answer, and only its recording can. */
  holds(instance) {
    return isOut(this.placesOf(instance), this.#hidden());
  }

  /** For an answer made of the rows of many sessions: how many of these were not read, or not whole. */
  sessionsLeft(instances) {
    const n = this.#hidden().length ? instances.filter((id) => this.holds(id)).length : 0;
    return n ? { sessions_left_out: n, sessions_left_out_are: SESSIONS } : {};
  }
  /** The row of a session that may be shown as a whole. */
  session(id) {
    const row = this.#store.instance(id);
    if (!this.holds(id)) return row;
    if (this.placesOf(id)) throw new Error(REFUSED);
    throw new Error(`Instance ${id} ${EARLIER}${this.again(id)}`);
  }
  /** How to save a session once more, so that it says whose each thing in it is. */
  again(id) {
    const [file] = filesOf(this.#store, id);
    return file
      ? `overview, events and scripts answer from its recording. For the rest save it again: import {"recording": ${JSON.stringify(file)}}`
      : 'It has no recording that could say so: open the page again with capture or watch, or import its .c1rec file';
  }

  /** Every site that has anything to do with an open recording, over all kinds of things in it. */
  placesIn({ session }) {
    return session.sites && [...session.sites];
  }
  /** Throws when anything in an open recording is hidden. For all that takes it as a whole, such as a replay. */
  needsAll(opened, what) {
    if (!this.mayTell(() => this.placesIn(opened))) throw new Error(`${PARTLY}, so ${what}`);
  }

  /** Asks another store by the same rule, such as that of a recording which is only a file. */
  askIn(store, run) {
    return store.askedBy(this.#hidden, run);
  }

  /** Whose a row of a saved session is. */
  placeOfRow(table, id) {
    const sql = `SELECT place FROM ${table} WHERE id=?`;
    const place = this.#store.whole(() => this.#store.all(sql, Number(id)))[0]?.place;
    return place ? JSON.parse(place) : undefined;
  }
  /** What is saved with something that was made from these places. When nobody knows one of them, that counts too. */
  madeFrom(places) {
    return JSON.stringify([...new Set(places.flatMap((place) => place ?? [NOBODY_KNOWN]))]);
  }
  /**
   * Whether something may be told that was written down from sessions: a note, a mark, a name, code that was checked.
   * All places it was made from count, which `place` has as madeFrom() wrote them. An earlier version saved none; then
   * `otherwise()` says what is known.
   */
  mayTellMade(place, otherwise) {
    return place ? this.mayTell(() => JSON.parse(place)) : otherwise();
  }

  /** Whether a place, as it is known or saved, may be told. One that takes long to find is given as a function. */
  mayTell(place) {
    const hidden = this.#hidden();
    return !hidden.length || !isOut(typeof place === 'function' ? place() : place, hidden);
  }
  /** Whether a script, by the digest of its text, was in a place that may be told. */
  mayTellScript(digest) {
    const isShown = () => this.#store.all('SELECT 1 FROM scripts WHERE hash=? LIMIT 1', digest).length > 0;
    return !this.#hidden().length || isShown() || (!hidesSites(this.#hidden()) && !this.isSaved(digest));
  }
  /** Whether any saved session has a script, shown or not. For the number of what is left out, never for an answer. */
  isSaved(digest) {
    const sql = 'SELECT 1 FROM scripts WHERE hash=? LIMIT 1';
    return this.#store.whole(() => this.#store.all(sql, digest)).length > 0;
  }
  /** Whether an address, such as where a session began, is of no hidden site. */
  mayName(address) {
    return this.mayTell(sitesOf(address));
  }
  /** Whether a session may stand in a list. Its address is that of an ordinary page, if there was any (import.js). */
  mayList({ url, places, config }) {
    if (!this.mayName(url)) return false;
    if (!places || this.mayTell(JSON.parse(places).filter((site) => site === PRIVATE))) return true;
    return (JSON.parse(config ?? '{}').pages ?? []).some((page) => !page.private);
  }
}
