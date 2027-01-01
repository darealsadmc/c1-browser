// The worker's part of the Diff view: the runs of this recording and of a second one, and the last comparison.
import { apart } from './apart.js';
import { fromFiles } from './files.js';
import { filterOf } from './filter.js';
import { answerOf, opOf, resultOf, targetOf } from './names.js';
import { partyOf } from './parties.js';
import { Reader } from './reader.js';
import { readInside } from './read-inside.js';
import { fromKept } from './recordings.js';
import { RequestFields } from './request-fields.js';
import { compareRuns, firstOf, itemsOf, mainRun, runBefore, runsOf } from './run-diff.js';

const MOST = 20_000; // Rows for the page
const VALUES = 50; // Of one row in detail
const pause = () =>
  new Promise((go) => {
    setTimeout(go);
  });

export class Runs {
  #session;
  #other = null; // { name, session, fields }
  #rows = [];
  #loads = 0;
  #asked = 0;
  constructor(session) {
    this.#session = session;
  }

  // Reads a second recording. `tell` gets the part that is done.
  async load({ files, recording }, tell) {
    const reader = new Reader({ ask: files ? fromFiles(files) : fromKept(recording) });
    const mine = ++this.#loads;
    for (let more = true; more;) {
      more = (await reader.step()).more;
      tell(reader.read / (reader.read + reader.behind));
      await pause();
      if (mine !== this.#loads) throw new Error('Stopped');
    }
    this.other(files?.[0].name ?? recording.name, reader.session);
    return this.list();
  }
  // A second recording that was read to its end.
  other(name, session) {
    session.end();
    // The filter asks whose host it is. For the first recording worker.js says so.
    for (const i of session.items)
      if (i) i.party = partyOf(i.kind === 'send' ? i.url : i.who?.url, session.pages.get(i.page)?.url);
    this.#other = { name, session, fields: new RequestFields(session) };
  }

  // Ends the reading of a second recording.
  stop() {
    this.#loads++;
  }

  // The runs to choose from, and which two somebody means who chose none.
  list() {
    const runs = runsOf(this.#session);
    const newest = runs.length ? mainRun(runs) : undefined;
    const before = newest && runBefore(runs, newest);
    if (!this.#other) return { runs, suggested: { a: (before ?? newest)?.n, b: before && newest.n, isOther: false } };
    const others = runsOf(this.#other.session);
    const other = { name: this.#other.name, runs: others };
    return {
      runs,
      other,
      suggested: { a: newest?.n, b: others.length ? mainRun(others).n : undefined, isOther: true },
    };
  }

  // query: only rows of which one side or both fit this filter. The runs are compared whole before that, so that a call
  // never has another partner because of a filter.
  async compare({ a, b, isOther, query = '' }) {
    const sessionB = isOther ? this.#other?.session : this.#session;
    const [runA, runB] = [runsOf(this.#session)[a - 1], sessionB && runsOf(sessionB)[b - 1]];
    if (!runA || !runB) throw new Error('This run is not there any more');
    const mine = ++this.#asked;
    if (isOther) await readInside(sessionB, this.#other.fields, query);
    // The rows that are kept for detail() are those of the newest question.
    if (mine !== this.#asked) throw new Error('Something else was asked');
    const {
      lanes,
      rows: all,
      elsewhere,
    } = compareRuns(...[itemsOf(this.#session, runA), itemsOf(sessionB, runB)], ...[this.#session, sessionB]);
    const fits = filterOf(query);
    const isWanted = (side) => side?.items.some((i) => fits(i, side.item.at - side.since));
    const rows = query ? all.filter((r) => isWanted(r.a) || isWanted(r.b)) : all;
    const first = firstOf(rows);
    this.#rows = rows;
    const numberOf = (row) => (row ? rows.indexOf(row) : undefined);
    return {
      lanes,
      elsewhere: elsewhere.length, // Of the same ones, before the filter
      rows: rows.slice(0, MOST).map(briefly),
      hidden: Math.max(0, rows.length - MOST),
      first: { value: numberOf(first.value), path: numberOf(first.path) },
    };
  }

  detail(n) {
    const row = this.#rows[n];
    const { item } = row.a ?? row.b;
    const [a, b] = [row.a, row.b].map((side) => side && sideOf(side));
    return { is: row.is, op: opOf(item), target: targetOf(item), a, b, more: apart(row, [a, b]) };
  }
}

const shown = (step) => step && `${resultOf(step.item)}${step.calls > 1 ? `  ×≥${step.calls}` : ''}`;
function briefly({ is, lane, a, b, fields, restless }, n) {
  const { item } = a ?? b;
  const at = Math.min(a?.since ?? Infinity, b?.since ?? Infinity);
  return {
    n,
    is,
    lane,
    restless,
    at,
    sinceA: a?.since,
    sinceB: b?.since,
    op: opOf(item),
    target: targetOf(item),
    a: shown(a),
    b: shown(b),
    // What the table cannot show, by name
    unseen: is === 'changed' && shown(a) === shown(b) ? Object.keys(fields).join(', ') : undefined,
    who: item.who,
    kind: item.kind,
  };
}
function sideOf({ item, items, calls, since }) {
  const { id, args, who, stack } = item;
  const values = [...new Set(items.map((i) => i.value).filter((v) => v !== undefined))].slice(0, VALUES);
  return {
    id,
    since,
    calls,
    args,
    status: item.kind === 'send' ? answerOf(item).text : undefined,
    who,
    stack,
    values,
    url: item.kind === 'send' ? item.url : undefined,
  };
}
