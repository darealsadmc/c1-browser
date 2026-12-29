// Who asks the store. While an agent asks and sites are hidden, no query sees a row of them: every table with a column
// `place` is covered by a view of the same name, and the bytes of a digest are only read when a row that may be shown
// has them. So a verb that forgets to ask cannot tell anything either. isOut() in hidden-places.js decides, here as
// everywhere.
import { AsyncLocalStorage } from 'node:async_hooks';
import { isOut } from './hidden-places.js';

export const REFUSED =
  'This is of a private window or a site the person has hidden from agents, or nothing says whose it is. ' +
  'overview, events and scripts answer without it; name one thing with recording and event';
const BYTES = { requests: ['req_body', 'resp_body'], scripts: ['hash'], frames: ['body'], texts: ['hash'] };
// An event also names who called it and why, so it is only shown from a session without any hidden site.
const ALSO = { events: ' AND c1_shown((SELECT places FROM main.instances i WHERE i.id=t.instance))' };

export class Asker {
  #db;
  #tables;
  #asks = new AsyncLocalStorage();
  #hidden = []; // Of the query that runs now
  #verdicts = new Map(); // Place as it is saved -> 1 or 0, for these sites
  #isCovered = false;
  #isIndexed = false;
  constructor(db, tables) {
    this.#db = db;
    this.#tables = tables;
    db.function('c1_shown', (place) => this.#shown(place));
  }

  // The views are only there while something is hidden, so that nobody else waits for them.
  #cover() {
    for (const table of this.#tables) {
      const columns = this.#db.prepare(`PRAGMA main.table_info(${table})`).all();
      const kept = columns.map((c) => `t.${c.name}`).filter((c) => c !== 't.place');
      const shown = `c1_shown(t.place)${ALSO[table] ?? ''}`;
      this.#db.exec(`CREATE TEMP VIEW ${table} AS SELECT ${kept} FROM main.${table} t WHERE ${shown}`);
    }
  }
  #uncover() {
    for (const table of this.#tables) this.#db.exec(`DROP VIEW temp.${table}`);
  }

  #shown(place) {
    let verdict = this.#verdicts.get(place);
    if (verdict === undefined) {
      verdict = isOut(place === null ? undefined : JSON.parse(place), this.#hidden) ? 0 : 1;
      this.#verdicts.set(place, verdict);
    }
    return verdict;
  }

  /** Before a query. A person can hide a site while a long answer is made. */
  begin() {
    const hidden = this.#asks.getStore()?.() ?? [];
    if (hidden.join('\n') === this.#hidden.join('\n')) return;
    this.#hidden = hidden;
    this.#verdicts.clear();
    if (this.#isCovered === hidden.length > 0) return;
    if (this.#isCovered) this.#uncover();
    else this.#cover();
    this.#isCovered = !this.#isCovered;
  }
  during(hidden, run) {
    return this.#asks.run(hidden, run);
  }

  /** Bytes that no row has are of no recording: a note, or code somebody wrote. */
  mayRead(hash) {
    this.begin();
    if (!this.#hidden.length) return;
    this.#index();
    const has = (schema) =>
      Object.entries(BYTES).some(([table, columns]) =>
        columns.some((c) => this.#db.prepare(`SELECT 1 FROM ${schema}${table} WHERE ${c}=? LIMIT 1`).get(hash)),
      );
    if (!has('') && has('main.')) throw new Error(REFUSED);
  }
  #index() {
    if (this.#isIndexed) return;
    this.#isIndexed = true;
    for (const [table, columns] of Object.entries(BYTES)) {
      for (const c of columns) this.#db.exec(`CREATE INDEX IF NOT EXISTS main.${table}_${c} ON ${table}(${c})`);
    }
  }
}
