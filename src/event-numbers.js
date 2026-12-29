// Which event of a saved session is which item of its recording. Both were made from the same records, but not in the
// same pieces: the same line doing the same thing again is one item here and can be several events there.
import { inOrder } from './in-order.js';

const SAME_MOMENT = 5000; // Milliseconds. The two sides can have taken the time from different clocks.

const markOf = (x) => x.mark && `${x.mark}`;
// What the network service saw has no such mark, so it is told apart by what it is and when.
const looksOf = (x) => JSON.stringify([x.kind, x.kind === 'send' ? x.url : x.name, x.domain]);
function lineOf({ mark, kind, how, name, value, who }) {
  return JSON.stringify([mark?.slice(0, 2), kind, how, name, value, who?.url, who?.line, who?.column]);
}

function nearest(list = [], at) {
  if (list.length === 1) return list[0];
  let best;
  for (const x of list) if (!best || Math.abs(x.at - at) < Math.abs(best.at - at)) best = x;
  return best && Math.abs(best.at - at) < SAME_MOMENT ? best : undefined;
}

// Two requests to one address in one millisecond look alike, so all of them are paired at once and stay in their order.
// Where one side has more, what else is known of a request says which one the other side lacks.
const TOLD = ['method', 'sent', 'status'];
const OTHER = 0.01; // As much as 50 ms
function apart(item, event) {
  const time = Math.abs(item.at - event.at) / SAME_MOMENT;
  const others = TOLD.filter((k) => item[k] !== undefined && event[k] !== undefined && item[k] !== event[k]);
  return time < 1 ? time + others.length * OTHER : Infinity;
}
function pairsOf(items, events) {
  if (items.length === 1 && events.length === 1) return [[items[0], events[0]]];
  const byTime = (list) => list.toSorted((a, b) => a.at - b.at);
  return inOrder(byTime(items), byTime(events), apart);
}

export class EventNumbers {
  #store;
  #instance;
  #items;
  #events; // Read when the first number is asked for
  #scripts;
  #session;
  #requests; // { count, eventOf, itemOf }: the pairs, for as many items as there were
  constructor(store, instance, session) {
    this.#store = store;
    this.#instance = instance;
    this.#items = session.items;
    this.#session = session;
  }

  #read() {
    if (this.#events) return this.#events;
    // The numbers of what is left out count as well, so that all others stay the same.
    const sql = 'SELECT id, data FROM events WHERE instance=? ORDER BY item';
    const rows = this.#store.whole(() => this.#store.all(sql, this.#instance));
    const all = rows.map((r) => ({ ...JSON.parse(r.data), event: r.id }));
    const unmarked = all.filter((e) => !e.mark);
    this.#events = {
      all: new Map(all.map((e) => [e.event, e])),
      marked: new Map(all.filter(markOf).map((e) => [markOf(e), e.event])),
      looks: Map.groupBy(unmarked, looksOf),
    };
    return this.#events;
  }

  #paired() {
    const count = this.#items.length;
    if (this.#requests?.count === count) return this.#requests;
    const isRequest = (x) => x.kind === 'send' && !x.mark;
    const here = Map.groupBy(this.#items.filter(isRequest), looksOf);
    const [eventOf, itemOf] = [new Map(), new Map()];
    for (const [looks, items] of here) {
      for (const [item, { event }] of pairsOf(items, this.#read().looks.get(looks) ?? [])) {
        eventOf.set(item, event);
        itemOf.set(event, item);
      }
    }
    this.#requests = { count, eventOf, itemOf };
    return this.#requests;
  }

  // Undefined when the saved session has no such event.
  of(item) {
    const { marked, looks } = this.#read();
    if (item.kind === 'send' && !item.mark) return this.#paired().eventOf.get(item);
    return item.mark ? marked.get(markOf(item)) : nearest(looks.get(looksOf(item)), item.at)?.event;
  }

  // Both sides keep scripts in the order the engine told of them.
  script(script) {
    const sql = 'SELECT id, url, hash FROM scripts WHERE instance=? ORDER BY id';
    this.#scripts ??= this.#store.whole(() => this.#store.all(sql, this.#instance));
    const row = this.#scripts.length === this.#session.scripts.length ? this.#scripts[script.id] : undefined;
    return row?.url === script.url ? { script: row.id, hash: row.hash } : {};
  }

  item(event) {
    const e = this.#read().all.get(event);
    if (!e) return undefined;
    if (!e.mark && e.kind === 'send') return this.#paired().itemOf.get(event);
    if (!e.mark) {
      const alike = this.#items.filter((i) => !i.mark && looksOf(i) === looksOf(e));
      return nearest(alike, e.at);
    }
    const mark = markOf(e);
    return this.#items.find((i) => markOf(i) === mark) ?? this.#items.find((i) => lineOf(i) === lineOf(e));
  }
}
