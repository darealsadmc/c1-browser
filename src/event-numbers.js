// Which event of a saved session is which item of its recording. Both were made from the same records, but not in the
// same pieces: the same line doing the same thing again is one item here and can be several events there.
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

export class EventNumbers {
  #store;
  #instance;
  #items;
  #events; // Read when the first number is asked for
  #scripts;
  #session;
  constructor(store, instance, session) {
    this.#store = store;
    this.#instance = instance;
    this.#items = session.items;
    this.#session = session;
  }

  #read() {
    if (this.#events) return this.#events;
    const rows = this.#store.all('SELECT id, data FROM events WHERE instance=? ORDER BY item', this.#instance);
    const all = rows.map((r) => ({ ...JSON.parse(r.data), event: r.id }));
    const unmarked = all.filter((e) => !e.mark);
    this.#events = {
      all: new Map(all.map((e) => [e.event, e])),
      marked: new Map(all.filter(markOf).map((e) => [markOf(e), e.event])),
      looks: Map.groupBy(unmarked, looksOf),
    };
    return this.#events;
  }

  // Undefined when the saved session has no such event.
  of(item) {
    const { marked, looks } = this.#read();
    return item.mark ? marked.get(markOf(item)) : nearest(looks.get(looksOf(item)), item.at)?.event;
  }

  // Both sides keep scripts in the order the engine told of them.
  script(script) {
    this.#scripts ??= this.#store.all('SELECT id, url, hash FROM scripts WHERE instance=? ORDER BY id', this.#instance);
    const row = this.#scripts.length === this.#session.scripts.length ? this.#scripts[script.id] : undefined;
    return row?.url === script.url ? { script: row.id, hash: row.hash } : {};
  }

  item(event) {
    const e = this.#read().all.get(event);
    if (!e) return undefined;
    if (!e.mark) {
      const alike = this.#items.filter((i) => !i.mark && looksOf(i) === looksOf(e));
      return nearest(alike, e.at);
    }
    const mark = markOf(e);
    return this.#items.find((i) => markOf(i) === mark) ?? this.#items.find((i) => lineOf(i) === lineOf(e));
  }
}
