// Requests of which no record says who asked: only the network told them, or the record of the page is still to come.
// Nobody knows whose they are, so while a site is hidden something empty stands for each, until its page is known.
// What came with one, such as a cookie or the next address of the server, waits with it.
export class Unasked {
  #waiting = new Map(); // Item -> { isHeld, isAlone, after, body, record }

  has(item) {
    return this.#waiting.has(item);
  }
  /** Whether something else stands in the list for it. */
  isHeld(item) {
    return this.#waiting.get(item)?.isHeld ?? false;
  }
  /** `first`: the one it came with. `record`: { task } or { cookie }, by which leave-out.js finds it. */
  add(item, { isHeld, first, record }) {
    this.#waiting.set(item, { isHeld, isAlone: !first, after: [], body: undefined, record });
    this.#waiting.get(first)?.after.push(item);
  }
  keep(item, body) {
    this.#waiting.get(item).body = body;
  }
  /** Whoever asked is known now: { item, isHeld, body } of it and of everything that came with it. */
  take(item) {
    const known = this.#waiting.get(item);
    if (!known) return [];
    this.#waiting.delete(item);
    return [{ item, isHeld: known.isHeld, body: known.body }, ...known.after.flatMap((next) => this.take(next))];
  }
  find(fits) {
    return [...this.#waiting.keys()].find(fits);
  }
  /** What is left out because of this: how many requests, how many cookies without one, and where all of it is. */
  get left() {
    const held = [...this.#waiting].filter(([, { isHeld }]) => isHeld);
    const all = (key) => new Set(held.map(([, { record }]) => record[key]).filter((x) => x !== undefined));
    return {
      requests: held.filter(([item]) => item.kind === 'send').length,
      alone: held.filter(([item, { isAlone }]) => isAlone && item.kind !== 'send').length,
      tasks: all('task'),
      cookies: all('cookie'),
    };
  }
}
