// Follows every piece of a script through all rewriting, so that a place in the readable code can be shown beside its
// place in the original, and the other way round. While the text is rewritten, marks stand in it: each piece that was
// taken over begins with one that says where it stood, and so does each piece that was made for something else. After
// every round the marks are taken out again. Nothing is compared or guessed.
import { below, parse } from './scopes.js';

// Characters for private use. A script that has them itself cannot be followed.
const [SAME, MADE, END, OVER] = ['\uE8A0', '\uE8A1', '\uE8A2', '\uE8A3'];
const MARK = /[\uE8A0\uE8A1]([\da-z]+)\uE8A2|\uE8A3/g;
export const canFollow = (text) => !/[\uE8A0-\uE8A3]/.test(text);

/** A piece of the text that stood at this position. What follows without a mark was made. */
export const kept = (text, at) => `${SAME}${at.toString(36)}${END}${text}${OVER}`;
/** A piece that is new and stands for what was at this position. */
export const madeFor = (text, at) => `${MADE}${at.toString(36)}${END}${text}`;
export const bare = (text) => text.replace(MARK, '');

// A letter of a name, a keyword or a number. Of two that meet, one word would become of two.
const LETTER = /[\w$\\]|[^\0-\x7f\uE8A0-\uE8A3]/;
const BEGINS = new RegExp(`^(?:[\uE8A0\uE8A1][\\da-z]+\uE8A2|\uE8A3)*(?:${LETTER.source})`);
const ENDS = new RegExp(`(?:${LETTER.source})\uE8A3*$`);
export const isLetter = (char) => LETTER.test(char);
export const beginsWithLetter = (text) => BEGINS.test(text);
export const endsWithLetter = (text) => ENDS.test(text.slice(-20));

/** Pieces in order: from `starts[n]` on, the text comes from `from[n]`. `made[n]`: it stands for what was there. */
class Pieces {
  starts = [];
  from = [];
  made = [];
  add(start, from, isMade) {
    const last = this.starts.length - 1;
    const goesOn = last >= 0 && !isMade && !this.made[last] && from - this.from[last] === start - this.starts[last];
    if (goesOn) return;
    if (last >= 0 && this.starts[last] === start) {
      [this.from[last], this.made[last]] = [from, isMade];
      return;
    }
    this.starts.push(start);
    this.from.push(from);
    this.made.push(isMade);
  }
  indexAt(position) {
    let [low, high] = [0, this.starts.length - 1];
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (this.starts[middle] <= position) low = middle;
      else high = middle - 1;
    }
    return low;
  }
  /** { from, isMade } for a position in the text. */
  at(position) {
    const n = this.indexAt(position);
    if (!this.starts.length || this.starts[n] > position) return { from: 0, isMade: true };
    return { from: this.from[n] + (this.made[n] ? 0 : position - this.starts[n]), isMade: this.made[n] };
  }
}

export class Origins {
  /** `isOn`: otherwise nothing is marked and nothing is kept. */
  constructor(text, isOn) {
    this.text = text;
    this.isOn = isOn && canFollow(text);
    this.pieces = new Pieces();
    this.pieces.add(0, 0, false);
  }
  /** Takes the marks out of rewritten text and keeps what they say. Gives the text. */
  take(marked) {
    if (!this.isOn) return marked;
    const before = this.pieces;
    const now = new Pieces();
    let text = '';
    let [end, from, isMade] = [0, 0, true];
    const piece = (to) => {
      const length = to - end;
      if (!length) return;
      const start = text.length;
      text += marked.slice(end, to);
      if (isMade) {
        now.add(start, before.at(from).from, true);
        return;
      }
      // The piece can go over several of the last round.
      let n = before.indexAt(from);
      for (let at = from; at < from + length; n++) {
        const next = before.starts[n + 1] ?? Infinity;
        const { from: origin, isMade: wasMade } = before.at(at);
        now.add(start + at - from, origin, wasMade);
        at = next;
      }
    };
    for (const m of marked.matchAll(MARK)) {
      piece(m.index);
      const last = Math.max(from, from + (isMade ? 0 : m.index - end - 1));
      end = m.index + m[0].length;
      [from, isMade] = m[0] === OVER ? [last, true] : [parseInt(m[1], 36), m[0][0] === MADE];
    }
    piece(marked.length);
    this.pieces = now;
    return text;
  }
}

/**
 * What a layout changed: the nodes stay the same ones in the same order. Gives [[start, end, start before]] of the
 * nodes of the new text, or null when the two texts are not the same code.
 */
export function sameNodes(before, after) {
  const [a, b] = [before, after].map((text) => nodesOf(parse(text)));
  if (a.length !== b.length || a.some((node, n) => node.type !== b[n].type)) return null;
  return b.map((node, n) => [node.start, node.end, a[n].start]);
}
function nodesOf(ast) {
  const all = [];
  const visit = (node) => {
    // `a && (b && c)` is written without brackets, which groups the same parts in another way.
    if (!/^(EmptyStatement|LogicalExpression)$/.test(node.type)) all.push(node);
    for (const x of below(node)) visit(x);
  };
  visit(ast);
  return all;
}

/** The places of readable code and of the original beside each other. */
export class Places {
  #nodes; // { start, end, from, isMade }: nodes of the readable code by their start, outer ones first
  #byOrigin;
  constructor({ original, readable, nodes, pieces }) {
    Object.assign(this, { original, readable });
    this.#nodes = nodes.slice(1).map(([start, end, before]) => ({ start, end, ...pieces.at(before) }));
    this.#byOrigin = this.#nodes.toSorted((a, b) => a.from - b.from || a.end - a.start - (b.end - b.start));
  }
  get nodes() {
    return this.#nodes;
  }
  /** Where the smallest part of the readable code around a position comes from: { from, isMade, start, end }. */
  toOriginal(position) {
    let best = null;
    for (const node of this.#nodes) {
      if (node.start > position) break;
      if (node.end > position && (!best || node.end - node.start <= best.end - best.start)) best = node;
    }
    return best;
  }
  /**
   * What became of a place in the original: the parts of the readable code that begin with it. If there is none, those
   * of the nearest place before it in `within`, a range of the original such as its statement, or [].
   */
  toReadable(position, within = [position, position + 1]) {
    const all = this.#byOrigin;
    let [low, high] = [0, all.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (all[middle].from <= position) low = middle + 1;
      else high = middle;
    }
    let n = low - 1;
    if (n < 0 || all[n].from < within[0]) {
      if (!all[low] || all[low].from >= within[1]) return [];
      n = low;
    }
    const { from } = all[n];
    const same = [];
    for (let k = n; k >= 0 && all[k].from === from; k--) same.unshift(all[k]);
    for (let k = n + 1; k < all.length && all[k].from === from; k++) same.push(all[k]);
    // Of parts inside of each other the largest one, but every copy.
    const holds = (y, x) => y.start <= x.start && y.end >= x.end && y.end - y.start > x.end - x.start;
    const isRepeated = (x, k) => same.slice(0, k).some((y) => y.start === x.start && y.end === x.end);
    return same.filter((x, k) => !isRepeated(x, k) && !same.some((y) => holds(y, x)));
  }
}
