// Entries that an instruction puts at the end of a list and takes away again, as with `s.push(a, b); s.pop()`. The
// shorter length takes them away without naming them, so nobody may write them down as something it does.
//
// Everything is counted from the length that the list had when the instruction began. Two reads of the length can give
// another number each, so a number that was read is only used if every change until then was counted as well. What
// cannot be counted ends it for that list, because with another input it could be another entry. So does a call that
// got the list: it can have changed it.

export class ListEnds {
  #lists = new Map(); // Id -> { start, lengths, entries: Map of place -> its number behind `start`, isLost }

  #about(id) {
    if (!this.#lists.has(id)) this.#lists.set(id, { lengths: new Set(), entries: new Map(), isLost: false });
    return this.#lists.get(id);
  }
  // How far behind the first length a place or a new length is, or undefined.
  #counted(id, node) {
    const [from, more] = parted(node);
    if (from.op !== 'cell' || from.args[1].v !== 'length' || from.args[0].v?.id !== id) return undefined;
    const about = this.#about(id);
    if (about.start === undefined) about.lengths.add((about.start = from.v));
    return about.lengths.has(from.v) ? from.v - about.start + more : undefined;
  }

  /** An entry was written to `place`, after which the list has `length` entries. */
  put(list, place, key, length) {
    const about = this.#about(list.id);
    const at = this.#counted(list.id, key);
    const canBeLonger = length === undefined || key.v + 1 === length;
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
    about.isLost ||= at === undefined || calls.some((call) => gets(call, list));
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
