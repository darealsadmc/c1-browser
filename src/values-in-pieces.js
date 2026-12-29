// Finds a secret that somebody wrote in pieces, with dashes, commas or characters nobody sees between them. It looks
// only at letters and digits, in a text from which the rest was taken out. Every answer passes here, so it is made for
// a text that holds nothing: that costs one look at each place.
const BLOCK = 4; // Characters that are looked up at once
const LEAST = 12; // So many in a row give a secret away. They always hold two whole blocks, one after the other.
const FAR = 16; // The same in answers that have nothing to do with where the secret comes from
const FILTER = 1 << 20;
const TWO = (1 << BLOCK) | 1;

const hashAt = (text, i) =>
  (text.charCodeAt(i) + 31 * text.charCodeAt(i + 1) + 961 * text.charCodeAt(i + 2) + 29791 * text.charCodeAt(i + 3)) &
  (FILTER - 1);

export class ValuesInPieces {
  #runs = new Map(); // secret -> { least: characters in a row that give it away, from: where it came from }
  #blocks = new Map(); // two blocks, eight characters -> [[secret, place]]
  #filter = new Uint32Array(FILTER >> 5); // One bit for each: small enough to stay near the processor

  /** `run`: so many characters in a row of the secret are hidden, Infinity for only all of it. */
  add(secret, run, from) {
    if (secret.length < LEAST) return;
    const least = Math.min(Math.max(run, LEAST), secret.length);
    const known = this.#runs.get(secret);
    if (known) {
      known.least = Math.min(known.least, least);
      known.from.add(from);
      return;
    }
    this.#runs.set(secret, { least, from: new Set([from]) });
    for (let at = 0; at + BLOCK <= secret.length; at += BLOCK) {
      const hash = hashAt(secret, at);
      this.#filter[hash >> 5] |= 1 << (hash & 31);
      const two = secret.slice(at, at + 2 * BLOCK);
      if (two.length < 2 * BLOCK) break;
      const places = this.#blocks.get(two);
      if (places) places.push([secret, at]);
      else this.#blocks.set(two, [[secret, at]]);
    }
  }

  #isKnown(text, at) {
    const hash = hashAt(text, at);
    return (this.#filter[hash >> 5] >> (hash & 31)) & 1;
  }

  /** Whether it is worth a closer look: two known blocks follow each other, whatever stands between the letters. */
  mayHold(text) {
    if (!this.#runs.size) return false;
    let [a, b, c] = [0, 0, 0]; // The three letters before this one
    let known = 0; // One bit for each of the last places: whether a known block ended there
    for (let i = 0; i < text.length; i++) {
      const d = text.charCodeAt(i);
      if (d > 122 || d < 48 || (d > 57 && d < 97)) continue;
      const hash = (a + 31 * b + 961 * c + 29791 * d) & (FILTER - 1);
      known = (known << 1) | ((this.#filter[hash >> 5] >> (hash & 31)) & 1);
      if ((known & TWO) === TWO) return true;
      a = b;
      b = c;
      c = d;
    }
    return false;
  }

  /** [begin, end] of every piece. `about`: the recordings the text is about, if that is known. */
  find(text, about) {
    const found = [];
    for (let at = 0; at + LEAST <= text.length + BLOCK; at++) {
      if (!this.#isKnown(text, at) || !this.#isKnown(text, at + BLOCK)) continue;
      for (const [secret, place] of this.#blocks.get(text.slice(at, at + 2 * BLOCK)) ?? []) {
        const { least, from } = this.#runs.get(secret);
        // The same distance as in secret-values.js: far from where it comes from, more of it has to be there.
        const isNear = !about || from.has(undefined) || about.some((name) => from.has(name));
        let [begin, end] = [at, at + 2 * BLOCK];
        while (begin > 0 && place > at - begin && text[begin - 1] === secret[place - (at - begin) - 1]) begin--;
        while (end < text.length && text[end] === secret[place + end - at]) end++;
        if (end - begin >= (isNear ? least : Math.max(least, FAR))) found.push([begin, end]);
      }
    }
    return found;
  }
}
