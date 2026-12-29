// Where somebody was: back, forward, and a list of the last places. A place is plain data with a `key` that says which
// one it is. The rest, such as how far a table was scrolled, may change while somebody is there.
const MOST = 200;

export class Trail {
  #places = [];
  #at = -1;

  get now() {
    return this.#places[this.#at];
  }
  // Somebody went on. The same place again is no step, and what was ahead is gone.
  go(place) {
    if (this.now?.key === place.key) {
      this.stay(place);
      return;
    }
    this.#places.splice(this.#at + 1, Infinity, place);
    if (this.#places.length > MOST) this.#places.shift();
    this.#at = this.#places.length - 1;
  }
  // What changed about the place without leaving it.
  stay(more) {
    if (this.now) this.#places[this.#at] = { ...this.now, ...more };
  }
  // way: -1 back, 1 forward, or any number of steps. Gives the place, or undefined when there is none.
  turn(way) {
    const place = this.#places[this.#at + way];
    if (place) this.#at += way;
    return place;
  }
  canTurn(way) {
    return this.#places[this.#at + way] !== undefined;
  }
  // The last places, the newest first: [{ place, way }], `way` being what turn() takes. A place stands there once.
  last(most = 12) {
    const seen = new Set([this.now?.key]);
    const out = [];
    for (let n = this.#places.length - 1; n >= 0 && out.length < most; n--) {
      const place = this.#places[n];
      if (seen.has(place.key)) continue;
      seen.add(place.key);
      out.push({ place, way: n - this.#at });
    }
    return out;
  }
  clear() {
    this.#places = [];
    this.#at = -1;
  }
}
