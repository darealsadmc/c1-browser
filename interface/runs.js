// The worker's part of the Diff view: the runs of this recording and of a second one, and the last comparison.
import { fromFiles } from './files.js';
import { opOf, resultOf, targetOf } from './names.js';
import { Reader } from './reader.js';
import { fromKept } from './recordings.js';
import { compareRuns, itemsOf, mainRun, runBefore, runsOf } from './run-diff.js';

const MOST = 20_000; // Rows for the page
const VALUES = 50; // Of one row in detail
const pause = () =>
  new Promise((go) => {
    setTimeout(go);
  });

export class Runs {
  #session;
  #other = null; // { name, session }
  #rows = [];
  #loads = 0;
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
    reader.session.end();
    this.#other = { name: files?.[0].name ?? recording.name, session: reader.session };
    return this.list();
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

  compare({ a, b, isOther }) {
    const sessionB = isOther ? this.#other?.session : this.#session;
    const [runA, runB] = [runsOf(this.#session)[a - 1], sessionB && runsOf(sessionB)[b - 1]];
    if (!runA || !runB) throw new Error('This run is not there any more');
    const { lanes, rows, first } = compareRuns(
      ...[itemsOf(this.#session, runA), itemsOf(sessionB, runB)],
      ...[this.#session, sessionB],
    );
    this.#rows = rows;
    const numberOf = (row) => (row ? rows.indexOf(row) : undefined);
    return {
      lanes,
      rows: rows.slice(0, MOST).map(briefly),
      hidden: Math.max(0, rows.length - MOST),
      first: { value: numberOf(first.value), path: numberOf(first.path) },
    };
  }

  detail(n) {
    const { is, a, b, fields = {} } = this.#rows[n];
    const { item } = a ?? b;
    return { is, op: opOf(item), target: targetOf(item), a: a && sideOf(a), b: b && sideOf(b), more: moreOf(fields) };
  }
}

// What differs and has no line of its own in the table of both sides: [[name, in a, in b]].
const HAVE_LINES = new Set(['value', 'args', 'calls', 'status', 'address']);
const moreOf = (fields) =>
  Object.entries(fields)
    .filter(([name]) => !HAVE_LINES.has(name))
    .map(([name, pair]) => [name, ...pair]);

const shown = (step) => step && `${resultOf(step.item)}${step.calls > 1 ? `  ×≥${step.calls}` : ''}`;
function briefly({ is, lane, a, b, restless }, n) {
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
    who: item.who,
    kind: item.kind,
  };
}
function sideOf({ item, items, calls, since }) {
  const { id, args, status, who, stack } = item;
  const values = [...new Set(items.map((i) => i.value).filter((v) => v !== undefined))].slice(0, VALUES);
  return { id, since, calls, args, status, who, stack, values, url: item.kind === 'send' ? item.url : undefined };
}
