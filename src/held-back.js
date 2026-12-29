// Which saved sessions may be shown as they are. The rows of one with a hidden site stay out of sight (asker.js), so an
// answer about it is taken from its recording, where each thing has its place again, or is refused.
import { REFUSED } from './asker.js';
import { isOut, sitesOf } from './hidden-places.js';
import { filesOf } from './opened.js';

const EARLIER =
  'was saved before C1 wrote down whose each thing in a session is, and a site is hidden from agents now. ';

const LEFT = 'of a site the person has hidden from agents, or nothing says whose they are';
/** How many were left out of a list, for its answer. */
export const leftOut = (n) => (n ? { left_out: n, left_out_are: LEFT } : {});

export class HeldBack {
  #store;
  #hidden;
  /** `hidden()` are the sites as the person wrote them. */
  constructor(store, hidden) {
    this.#store = store;
    this.#hidden = hidden;
  }

  #placesOf(instance) {
    const [row] = this.#store.all('SELECT places FROM instances WHERE id=?', Number(instance));
    return row?.places ? JSON.parse(row.places) : undefined;
  }
  /** Whether its rows cannot answer, and only its recording can. */
  holds(instance) {
    return isOut(this.#placesOf(instance), this.#hidden());
  }

  /** The row of a session that may be shown as a whole. */
  session(id) {
    const row = this.#store.instance(id);
    if (!this.holds(id)) return row;
    if (this.#placesOf(id)) throw new Error(REFUSED);
    throw new Error(`Instance ${id} ${EARLIER}${this.#again(id)}`);
  }
  #again(id) {
    const [file] = filesOf(this.#store, id);
    return file
      ? `overview, events and scripts answer from its recording. For the rest save it again: import {"recording": ${JSON.stringify(file)}}`
      : 'It has no recording that could say so: open the page again with capture or watch, or import its .c1rec file';
  }

  /** Whether a place, as it is known or saved, may be told. One that takes long to find is given as a function. */
  mayTell(place) {
    const hidden = this.#hidden();
    return !hidden.length || !isOut(typeof place === 'function' ? place() : place, hidden);
  }
  /** Whether a script, by the digest of its text, was in a place that may be told. */
  mayTellScript(digest) {
    if (!this.#hidden().length) return true;
    return this.#store.all('SELECT 1 FROM scripts WHERE hash=? LIMIT 1', digest).length > 0;
  }
  /** Whether an address, such as where a session began, is of no hidden site. */
  mayName(address) {
    return this.mayTell(sitesOf(address));
  }
}
