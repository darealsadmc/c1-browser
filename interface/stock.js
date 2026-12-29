// The events of the page as they lie there while somebody types, clicks and steps: which of them belong to a site, in
// which order they happened and when it began. Worked out once and again when events come.
export class Stock {
  #items;
  #sites = new Map(); // Which events -> what is known of them
  #open;

  /** `items`: all events by number. It can have holes. */
  constructor(items) {
    this.#items = items;
  }
  /** Something came, changed or was taken away. */
  forget() {
    this.#sites.clear();
    this.#open = undefined;
  }

  /** { items, inOrder, start, end, hasWorlds } of the events that are `here`; `name` stands for that choice. */
  of(name, here) {
    if (!this.#sites.has(name)) this.#sites.set(name, this.#look(here));
    return this.#sites.get(name);
  }
  #look(here) {
    const items = [];
    let [start, end, hasWorlds, isSorted] = [Infinity, 0, false, true];
    let before = -Infinity;
    for (const i of this.#items) {
      if (!i || i.own || !here(i)) continue;
      items.push(i);
      start = Math.min(start, i.at);
      end = Math.max(end, i.at + (i.took ?? 0));
      hasWorlds ||= !!i.world;
      isSorted &&= i.at >= before;
      before = i.at;
    }
    return { items, inOrder: isSorted ? items : items.toSorted((a, b) => a.at - b.at), start, end, hasWorlds };
  }

  /** The stops ('pause') or crashes that are not over. */
  open(kind) {
    if (!this.#open) {
      this.#open = { pause: [], crash: [] };
      for (const i of this.#items) if (i && !i.over) this.#open[i.kind]?.push(i);
    }
    return this.#open[kind];
  }
}
