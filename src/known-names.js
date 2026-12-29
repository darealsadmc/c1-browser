// What people and agents called the functions and VM handlers of a script, and who looked at it afterwards. A name
// belongs to the text of the script, not to its number in a recording, so it is there again in every recording of the
// same script. Nothing is deleted: a new name stands before the old one. Runs in the C1 page as well.

/** What a name belongs to: a function by its place in the script, or an opcode of the interpreter at `start`. */
export const keyOf = ({ kind, script, start, end, opcode }) =>
  [kind, script, start, kind === 'handler' ? opcode : end].join(' ');

export const NAME_STATES = {
  suggestion: 'an agent says so; nobody else has looked at it',
  checked: 'another agent looked at it and agrees',
  disputed: 'somebody looked at it and does not agree',
  stated: 'a person wrote it',
  confirmed: 'a person looked at it and agrees',
  refuted: 'a person looked at it and does not agree',
  carried:
    'it was given to another version of this code, and nobody has looked at it here; name it here to have it checked',
};
// The word of a person stands above that of an agent, and what nobody believes comes last.
const WEIGHT = { refuted: 0, disputed: 1, suggestion: 2, checked: 2, stated: 3, confirmed: 3 };

function stateOf(entry, checks) {
  const latest = [...new Map(checks.map((c) => [`${c.person} ${c.by}`, c])).values()];
  const person = latest.findLast((c) => c.person);
  if (person) return person.agrees ? 'confirmed' : 'refuted';
  if (latest.some((c) => !c.agrees)) return 'disputed';
  if (entry.person) return 'stated';
  return latest.length ? 'checked' : 'suggestion';
}

const inTime = (a, b) => {
  const [x, y] = [`${a.created} ${a.id}`, `${b.created} ${b.id}`];
  return x < y ? -1 : x > y ? 1 : 0;
};

export class KnownNames {
  #things = new Map(); // key -> its entries, the one that counts first
  /**
   * `names`: { id, kind, script, start, end, opcode, name, note, refs, by, person, created }.
   * `checks`: { id, of, by, person, agrees, why, created }, where `of` is the `id` of a name.
   * Every `id` is random and the same everywhere. The order is that of `created`.
   */
  constructor({ names, checks }) {
    const byName = Map.groupBy(checks.toSorted(inTime), (c) => c.of);
    for (const n of names.toSorted(inTime)) {
      const own = byName.get(n.id) ?? [];
      const entry = { ...n, key: keyOf(n), checks: own, state: stateOf(n, own) };
      this.#things.set(entry.key, [...(this.#things.get(entry.key) ?? []), entry]);
    }
    for (const list of this.#things.values()) list.sort((a, b) => WEIGHT[b.state] - WEIGHT[a.state] || inTime(b, a));
  }
  get size() {
    return this.#things.size;
  }
  /** The name that counts, with the others in `earlier`. */
  of(thing) {
    const [first, ...earlier] = this.#things.get(keyOf(thing)) ?? [];
    return first && { ...first, earlier };
  }
  /** One for each thing. */
  all() {
    return [...this.#things.values()].map(([first, ...earlier]) => ({ ...first, earlier }));
  }
}

const OPEN = new Set(['suggestion', 'disputed', 'refuted', 'carried']);
/** A name in a line of code: with a question mark as long as nobody else has agreed. */
export const marked = ({ name, state }) => (OPEN.has(state) ? `${name}?` : name);
