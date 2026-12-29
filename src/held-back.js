// Which saved sessions hold something of a site the person has hidden from agents. Their rows in the store do not say
// which frame each came from, so an answer about such a session is taken from its recording, where that is known
// (hidden-places.js), and what can only be answered from the rows is refused.
import { covers, siteInside } from './sites.js';

const ADDRESS = /\b(?:https?|wss?):\/\/[^\s"'\\<>/?#]+/gi;
// Where a browser wrote down an address: [table, columns].
const PLACES = [
  ['instances', ['url']],
  ['requests', ['url', 'initiator']],
  ['scripts', ['url', 'stack']],
  ['frames', ['url']],
  ['texts', ['url']],
  ['events', ['data']],
];
const USERS = [
  'requests WHERE req_body=?1 OR resp_body=?1',
  'scripts WHERE hash=?1',
  'frames WHERE body=?1',
  'texts WHERE hash=?1',
];
const REFUSED =
  'This saved session holds sites the person has hidden from agents. ' +
  'overview, events and scripts answer without them; name one thing with recording and event';

export class HeldBack {
  #store;
  #hidden;
  #sites = new Map(); // Of a session that has ended: its number -> the sites in it
  /** `hidden()` are the sites as the person wrote them. */
  constructor(store, hidden) {
    this.#store = store;
    this.#hidden = hidden;
  }

  #sitesIn(instance) {
    const known = this.#sites.get(instance);
    if (known) return known;
    const sites = new Set();
    for (const [table, columns] of PLACES) {
      const own = table === 'instances' ? 'id' : 'instance';
      const rows = this.#store.db.prepare(`SELECT ${columns.join()} FROM ${table} WHERE ${own}=?`);
      for (const row of rows.iterate(instance)) {
        for (const column of columns) {
          for (const [address] of (row[column] ?? '').matchAll(ADDRESS)) sites.add(siteInside(address));
        }
      }
    }
    const [row] = this.#store.all('SELECT ended FROM instances WHERE id=?', instance);
    if (row?.ended) this.#sites.set(instance, sites);
    return sites;
  }

  holds(instance) {
    const hidden = this.#hidden();
    return hidden.length > 0 && [...this.#sitesIn(Number(instance))].some((site) => covers(hidden, site));
  }

  /** The row of a session that may be shown as a whole. */
  session(id) {
    const row = this.#store.instance(id);
    if (this.holds(row.id)) throw new Error(REFUSED);
    return row;
  }

  /** Stored bytes may be read when one session that may be shown has them, or no session at all. */
  bytes(hash) {
    if (this.#hidden().length) {
      const rows = USERS.flatMap((from) => this.#store.all(`SELECT DISTINCT instance FROM ${from}`, hash));
      if (rows.length && rows.every((r) => this.holds(r.instance))) throw new Error(REFUSED);
    }
    return this.#store.get(hash);
  }

  /** Whether a text that holds an address, such as where a session began, names none of a hidden site. */
  mayName(text) {
    const hidden = this.#hidden();
    return !hidden.length || !(text ?? '').match(ADDRESS)?.some((address) => covers(hidden, siteInside(address)));
  }
}
