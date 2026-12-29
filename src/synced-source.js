// The readable code of a script beside the original: which line comes from where, what became of a place where the run
// stands, and all of it as a source map. The places come from src/origins.js. This is the data of the view.
import { Places } from './origins.js';
import { below, parse } from './scopes.js';

/** Turns positions into { line, column }, both from 1, and back. */
export class Lines {
  #starts = [0];
  constructor(text) {
    this.text = text;
    for (const m of text.matchAll(/\r\n|[\n\r\u2028\u2029]/g)) this.#starts.push(m.index + m[0].length);
  }
  get count() {
    return this.#starts.length;
  }
  at(position) {
    let [low, high] = [0, this.#starts.length - 1];
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (this.#starts[middle] <= position) low = middle;
      else high = middle - 1;
    }
    return { line: low + 1, column: position - this.#starts[low] + 1 };
  }
  /** The position of 'LINE:COLUMN'. */
  position(place) {
    const [, line, column] = /^(\d+):(\d+)$/.exec(place) ?? [];
    const start = this.#starts[line - 1];
    const end = this.#starts[line] ?? this.text.length + 1;
    const position = start + Number(column) - 1;
    if (!(position >= start && position < end)) throw new Error('Give a place in the original as LINE:COLUMN, both from 1'); // prettier-ignore
    return position;
  }
  written(position) {
    const { line, column } = this.at(position);
    return `${line}:${column}`;
  }
}

export class SyncedSource {
  #ast;
  constructor(places) {
    this.places = places;
    this.original = new Lines(places.original);
    this.readable = new Lines(places.readable);
  }
  /**
   * For each line of the readable code: { from: the place in the original of the first part that was taken over from
   * there, isMade: true if there is none, and C1 wrote the line for what stood there }, or null for a line such as `}`.
   */
  lines() {
    const found = Array(this.readable.count).fill(null);
    for (const node of this.places.nodes) {
      const n = this.readable.at(node.start).line - 1;
      if (!found[n] || (found[n].isMade && !node.isMade)) found[n] = node;
    }
    return found.map((x) => x && { from: this.original.written(x.from), isMade: x.isMade });
  }
  /**
   * What became of a place in the original, such as the one of a recorded call: { places: 'LINE:COLUMN' in the readable
   * code, one for each copy, isExact }. Without an exact one it is what is left of the statement around it, and places
   * is empty when nothing is left.
   */
  toReadable(place) {
    const { places, isExact } = this.besideOriginal(this.original.position(place));
    return { places: places.map((at) => this.readable.written(at)), isExact };
  }
  /** The same with positions, counted from 0: { places, isExact, isMade }. */
  besideOriginal(position) {
    const found = this.places.toReadable(position, this.#statementAt(position));
    const isMade = found.length > 0 && !!found[0].isMade;
    return {
      places: found.map((x) => x.start),
      isExact: found.length > 0 && found[0].from === position && !isMade,
      isMade,
    };
  }
  /** The place in the original of a position in the readable code, in the same form. */
  besideReadable(position) {
    const found = this.places.toOriginal(position);
    return { places: found ? [found.from] : [], isExact: found?.start === position, isMade: !!found?.isMade };
  }
  /** Where a place of the readable code comes from: { from, isMade }, or null. */
  toOriginal(place) {
    const found = this.places.toOriginal(this.readable.position(place));
    return found && { from: this.original.written(found.from), isMade: found.isMade };
  }
  // The smallest statement around a position. One that only holds others is no help.
  #statementAt(position) {
    this.#ast ??= parse(this.places.original);
    let best = [position, position + 1];
    const visit = (node) => {
      if (node.start > position || node.end <= position) return;
      if (/Statement$|Declaration$|Declarator$/.test(node.type)) best = [node.start, node.end];
      for (const x of below(node)) visit(x);
    };
    visit(this.#ast);
    return best;
  }
}

const DIGITS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function packed(number) {
  let rest = number < 0 ? (-number << 1) | 1 : number << 1;
  let text = '';
  do {
    const digit = rest & 31;
    rest >>>= 5;
    text += DIGITS[rest ? digit | 32 : digit];
  } while (rest);
  return text;
}
/**
 * The places as a source map (ECMA-426), which browsers and editors read. The original stands in it. `x_c1` is for the
 * Code view of C1: the readable code, and start, end, origin and isMade of each of its parts, one behind the other.
 */
export function sourceMapOf(places, { file, source }) {
  const synced = new SyncedSource(places);
  const last = { from: { line: 1, column: 1 }, line: 1, column: 1, start: -1 };
  let mappings = '';
  for (const node of places.nodes) {
    if (node.start === last.start) continue;
    const at = synced.readable.at(node.start);
    const from = synced.original.at(node.from);
    if (at.line > last.line) {
      mappings += ';'.repeat(at.line - last.line);
      last.column = 1;
    } else if (last.start >= 0) mappings += ',';
    const numbers = [at.column - last.column, 0, from.line - last.from.line, from.column - last.from.column];
    mappings += numbers.map(packed).join('');
    Object.assign(last, { ...at, from, start: node.start });
  }
  const nodes = places.nodes.flatMap((x) => [x.start, x.end, x.from, Number(x.isMade)]);
  return {
    version: 3,
    file,
    sources: [source],
    sourcesContent: [places.original],
    names: [],
    mappings,
    x_c1: { readable: places.readable, nodes },
  };
}

const PARTS = 4; // Numbers of one node
/** The places again from the text of such a map. */
export function placesFrom(text) {
  let map;
  try {
    map = JSON.parse(text);
  } catch {
    throw new Error('This is no source map');
  }
  const original = map?.sourcesContent?.[0];
  const { readable, nodes } = map?.x_c1 ?? {};
  const isWhole = [original, readable].every((x) => typeof x === 'string') && Array.isArray(nodes);
  if (!isWhole || nodes.length % PARTS || !nodes.every((n) => Number.isSafeInteger(n) && n >= 0))
    throw new Error('This source map was not made by c1 deobfuscate --map, or by an older version of it');
  const list = Array.from({ length: nodes.length / PARTS }, (_, n) => nodes.slice(n * PARTS, (n + 1) * PARTS));
  // The first one is that of the whole program, which Places leaves out.
  const rows = [null, ...list].map((x, n) => [x?.[0], x?.[1], n - 1]);
  const pieces = { at: (n) => ({ from: list[n][2], isMade: list[n][3] === 1 }) };
  return new Places({ original, readable, nodes: rows, pieces });
}
