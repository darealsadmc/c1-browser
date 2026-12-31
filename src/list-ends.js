// Entries that an instruction puts at the end of a list and takes away again, as with `s.push(a, b); s.pop()`. The
// shorter length takes them away without naming them, so nobody may write them down as something it does.
//
// Everything is counted from the length that the list had when the instruction began. Two reads of the length can give
// another number each, so a number that was read is only used if every change until then was counted as well. What
// cannot be counted ends it for that list, because with another input it could be another entry. So does a call that
// got the list: it can have changed it.

export class ListEnds {
  // Id -> { start, lengths, entries: Map of place -> its number behind `start`, isLost }. One that the instruction made
  // has `made`, the length it had in the code, and `now`, how long it is for any input, or undefined.
  // `cutTo`: its length, if that is shorter than it was at the beginning.
  #lists = new Map();

  #about(id) {
    if (!this.#lists.has(id)) this.#lists.set(id, { lengths: new Set(), entries: new Map(), isLost: false });
    return this.#lists.get(id);
  }
  // How far behind the first length a place or a new length is, or undefined.
  #counted(id, node) {
    const isMade = this.#lists.get(id)?.made !== undefined;
    if (isMade && node.op === 'const') return typeof node.v === 'number' ? node.v : undefined;
    const [from, more] = parted(node);
    if (isMade && from.op === 'const') return from.v + more;
    if (from.op !== 'cell' || from.args[1].v !== 'length' || from.args[0].v?.id !== id) return undefined;
    const about = this.#about(id);
    if (about.start === undefined) about.lengths.add((about.start = from.v));
    return about.lengths.has(from.v) ? from.v - about.start + more : undefined;
  }

  /** The instruction made this list. Its length stands in the code, so it is the same for every input. */
  made(list, length) {
    const counted = { start: 0, lengths: new Set([length]), entries: new Map(), isLost: false };
    this.#lists.set(list.id, { ...counted, made: length, now: length });
  }
  /**
   * Whether the length `v` that was read, after these `calls`, is the same for every input: the instruction made the
   * list, and it is known what it did with it since.
   */
  isFixed(list, v, calls) {
    const now = this.#lists.get(list?.id)?.now;
    return now !== undefined && now === v && !calls.some((call) => gets(call, list));
  }
  /**
   * The length that the list was cut to, if an entry with this key can lie behind it for another input: one that is not
   * found from the end. A list that the instruction made has the same length each time.
   */
  cutTo(list, key) {
    const about = this.#lists.get(list?.id);
    return about?.cutTo && about.now === undefined && !isFromEnd(list.id, key) ? about.cutTo : null;
  }
  /** The number of a list that the instruction made shows only now. */
  numbered(was, { id }) {
    const about = this.#lists.get(was.id);
    if (!about) return;
    const entries = [...about.entries].map(([place, n]) => [`${id}${place.slice(place.indexOf('.'))}`, n]);
    this.#lists.set(id, { ...about, entries: new Map(entries) });
  }
  /** Something else changed the list. */
  lose(list) {
    const about = this.#lists.get(list?.id);
    if (about) [about.isLost, about.now] = [true, undefined];
  }

  /** An entry was written to `place`, after which the list has `length` entries. */
  put(list, place, key, length) {
    const about = this.#about(list.id);
    const at = this.#counted(list.id, key);
    const canBeLonger = length === undefined || key.v + 1 === length;
    if (about.now !== undefined) about.now = at === undefined ? undefined : Math.max(about.now, at + 1);
    if (at === undefined || length === undefined) {
      about.entries.delete(place);
      about.isLost ||= canBeLonger;
      return;
    }
    about.entries.set(place, at);
    if (canBeLonger) about.lengths.add(length);
  }
  /**
   * The length was written, after these `calls`. Gives the places of the entries that were written before and are gone
   * with it.
   */
  cut(list, node, calls) {
    const about = this.#about(list.id);
    const at = this.#counted(list.id, node);
    about.cutTo = at === undefined || at < 0 ? node : null;
    if (about.now !== undefined) about.now = at;
    // What stands in the literal itself is told as written, and the shorter length behind it.
    const isInLiteral = at < about.made;
    about.isLost ||= at === undefined || isInLiteral || calls.some((call) => gets(call, list));
    if (about.isLost) return [];
    about.lengths.add(node.v);
    const gone = [...about.entries].filter(([, n]) => n >= at).map(([place]) => place);
    for (const place of gone) about.entries.delete(place);
    return gone;
  }
}
/** Whether a place in a list is found with its length, as in `s[s.length - 1]`. */
export function isFromEnd(id, { op, args }) {
  const [from, more] = args;
  if (!/^[-+]$/.test(op) || more?.op !== 'const') return false;
  return (from.op === 'cell' && from.args[1].v === 'length' && from.args[0].v?.id === id) || isFromEnd(id, from);
}
// Whether a call was given the list, or is a method of it.
const gets = ({ receiver, callee, args }, list) =>
  [receiver, ...(callee?.args ?? []), ...args].some((node) => node?.v === list);
// `t + 2` as [t, 2]
function parted(node) {
  const [from, more] = node.args;
  return node.op === '+' && more.op === 'const' && typeof more.v === 'number' ? [from, more.v] : [node, 0];
}
