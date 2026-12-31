// Names in a column that is too narrow for them. What tells two of them apart stays, and two names that differ never
// look the same. A name can have two parts with two spaces between them: its own, and where it is from. Its own part
// stays whole as long as it fits.
export const CUT = '…';
const FEWEST = 4; // Letters of the second part, the two spaces with them, below which it says nothing
const LEAST_FRONT = 3; // Letters of an interface, below which its property is cut as well

// Of what is left the end gets more: that is where a file or a property is named. A property stays whole if it can.
function middle(text, letters) {
  if (text.length <= letters) return text;
  const property = /\.\w+$/.exec(text)?.[0].length ?? 0;
  const half = Math.floor((letters - 1) / 3);
  const front = letters - 1 - property >= LEAST_FRONT ? Math.min(half, letters - 1 - property) : half;
  return `${text.slice(0, front)}${CUT}${text.slice(text.length - (letters - 1 - front))}`;
}
// From the first letter on in which it is not like the other one.
function fromDifference(text, other, letters) {
  let at = 0;
  while (at < text.length && text[at] === other[at]) at++;
  const front = Math.min(at, Math.floor((letters - 1) / 3));
  const rest = letters - 1 - front;
  return `${text.slice(0, front)}${CUT}${text.slice(Math.min(at, text.length - rest)).slice(0, rest)}`;
}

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
    const at = name.indexOf('  ');
    const own = at < 0 ? name : name.slice(0, at);
    const isWhole = at >= 0 && own.length + FEWEST <= letters;
    const [head, rest] = isWhole ? [`${own}  `, name.slice(at + 2)] : ['', name];
    const room = letters - head.length;
    const best = isWhole ? head + middle(rest, room) : own.length < letters ? own + CUT : middle(own, letters);
    const other = this.#names.get(best);
    if (other === undefined) return best;
    const short = head + fromDifference(rest, other.slice(head.length), room);
    if (!this.#names.has(short)) return short;
    // Nothing that fits tells them apart, so a number does.
    for (let n = 2; ; n++) {
      const numbered = `${name.slice(0, Math.max(0, letters - 1 - `${n}`.length))}${CUT}${n}`;
      if (!this.#names.has(numbered)) return numbered;
    }
  }
}
