// Names in a column that is too narrow for them. They are cut in the middle, because both ends tell what a thing is, and
// two names that differ never look the same.
const CUT = '…';

// Of `letters` that are left the end gets more: that is where a file or a property is named.
const cutAt = (name, letters, front) =>
  `${name.slice(0, front)}${CUT}${name.slice(name.length - (letters - 1 - front))}`;

export class ShortNames {
  #letters = 0;
  #names = new Map(); // short -> the name it stands for
  #shorts = new Map(); // the other way round

  /** `name` in at most `letters`. The same name always gives the same as long as the column keeps its width. */
  of(name, letters) {
    if (letters !== this.#letters) {
      this.#letters = letters;
      this.#names.clear();
      this.#shorts.clear();
    }
    if (name.length <= letters) return name;
    if (letters < 3) return name.slice(0, letters);
    const known = this.#shorts.get(name);
    if (known !== undefined) return known;
    const short = this.#free(name, letters);
    this.#names.set(short, name);
    this.#shorts.set(name, short);
    return short;
  }
  #free(name, letters) {
    const best = Math.floor((letters - 1) / 3);
    for (let away = 0; away < letters; away++) {
      for (const front of away ? [best + away, best - away] : [best]) {
        if (front < 0 || front > letters - 1) continue;
        const short = cutAt(name, letters, front);
        if (!this.#names.has(short)) return short;
      }
    }
    // They differ only in the middle: a number tells them apart.
    for (let n = 2; ; n++) {
      const short = `${name.slice(0, Math.max(0, letters - 1 - `${n}`.length))}${CUT}${n}`;
      if (!this.#names.has(short)) return short;
    }
  }
}
