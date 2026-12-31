// Which byte of a buffer holds what. A byte belongs to its buffer and its place there; typed arrays, DataViews and the
// buffer itself are only windows onto it. So a number written as one kind can be read as another, and it is known which
// bytes it was made of.
//
// src/taint.js asks here for one element and compares the value that these bytes give with the one V8 had. A store with
// `isShared` can change without a write to the object that is looked at.
import { spend } from './limit.js';
import { Ref } from './shadow.js';
import { picked } from './taint-lists.js';

const MOST_WRITTEN = 1 << 20; // Bytes that one call writes. More than this is not followed byte by byte

// Name in the trace -> [name in a DataView, bytes]
const KINDS = {
  i8: ['Int8', 1],
  u8: ['Uint8', 1],
  clamped: ['Uint8', 1],
  i16: ['Int16', 2],
  u16: ['Uint16', 2],
  i32: ['Int32', 4],
  u32: ['Uint32', 4],
  f32: ['Float32', 4],
  f64: ['Float64', 8],
};
const CLASSES = {
  Int8Array: 'i8',
  Uint8Array: 'u8',
  Uint8ClampedArray: 'clamped',
  Int16Array: 'i16',
  Uint16Array: 'u16',
  Int32Array: 'i32',
  Uint32Array: 'u32',
  Float32Array: 'f32',
  Float64Array: 'f64',
};
/** The kind of element of a class such as Uint8Array. Nothing for one that is not followed, such as BigInt64Array. */
export const kindOfClass = (name) => (Object.hasOwn(CLASSES, name) ? CLASSES[name] : undefined);
/** The kind that a function of a DataView such as getUint16 reads or writes. */
export const kindOfMethod = (name) => Object.keys(KINDS).find((kind) => KINDS[kind][0] === name.slice(3));

const scratch = new DataView(new ArrayBuffer(8));
const encoder = new TextEncoder();
/** How many bytes a letter has in UTF-8. */
export const widthOf = (char) => encoder.encode(char).length;

// What was written in one go: { node, start, size, kind, little, order }, `order` counting all that was written. The
// kind `text` is a letter in UTF-8, `any` is something whose bytes the trace does not tell. Nothing when the bytes are
// not known.
function bytesOf({ node: { v }, kind, size, little }) {
  if (kind === 'text') return encoder.encode(v);
  if (kind === 'any' || typeof v !== 'number') return null;
  const value = kind === 'clamped' ? Uint8ClampedArray.of(v)[0] : v;
  scratch[`set${KINDS[kind][0]}`](0, value, little);
  return new Uint8Array(scratch.buffer.slice(0, size));
}
// The number that is read when it is read in the way it was written.
function numberOf({ node: { v }, kind, little }) {
  if (typeof v !== 'number') return undefined;
  if (kind === 'clamped') return Uint8ClampedArray.of(v)[0];
  const [name] = KINDS[kind];
  scratch[`set${name}`](0, v, little);
  return scratch[`get${name}`](0, little);
}
// Whether nothing was written over a part of it.
function isStill(at, record) {
  for (let n = 1; n < record.size; n++) if (at.get(record.start + n) !== record) return false;
  return true;
}

export class Bytes {
  // Object -> { store, start, length, kind, size, by }, `length` in elements, if it is known. `by` chose where it
  // begins.
  #views = new Map();
  #stores = 0;
  #order = 0;

  /** The window that this object is, or nothing when its bytes are not followed. */
  viewOf = (v) => (v instanceof Ref ? this.#views.get(v.id) : undefined);
  /** `lengthFrom`: the node that decided how long it is. */
  add(v, { kind = null, length, lengthFrom }) {
    const size = kind ? KINDS[kind][1] : 1;
    const store = { id: `bytes ${++this.#stores}`, at: new Map(), objects: new Set(), lengthFrom };
    store.length = length === undefined ? undefined : length * size;
    return this.#window(v, { store, start: 0, length, kind, size });
  }
  /** Another window onto the same bytes. `start` counts bytes from the beginning of the one that is given. */
  share(v, of, { kind = null, start = 0, length, by = of.by }) {
    const size = kind ? KINDS[kind][1] : 1;
    const { store } = of;
    const begin = of.start + start;
    const left = store.length === undefined ? undefined : Math.floor((store.length - begin) / size);
    return this.#window(v, { store, start: begin, length: length ?? left, kind, size, by });
  }
  /** The whole buffer behind a typed array. */
  buffer = (v, { store }) => this.#window(v, { store, start: 0, length: store.length, kind: null, size: 1 });
  #window(v, view) {
    const { store } = view;
    this.#views.set(v.id, view);
    store.objects.add(v.id);
    if (store.objects.size > 1) store.isShared = true;
    return view;
  }
  /** Gives up following these bytes: { objects, nodes }, the numbers of the windows and all that was written. */
  forget({ store }) {
    for (const id of store.objects) this.#views.delete(id);
    return { objects: [...store.objects], nodes: this.#nodesIn(store.at.values()) };
  }

  /** `at` counts bytes from the beginning of the window. */
  write({ store, start, length, size: each }, at, { node, kind, little = true, size = KINDS[kind][1] }) {
    if (at < 0 || (length !== undefined && at + size > length * each)) return;
    const record = { node, start: start + at, size, kind, little, order: ++this.#order };
    for (let n = 0; n < size; n++) store.at.set(record.start + n, record);
  }
  /** Something was written to a place that `by` chose. It could have been any other one, so each byte tells of it. */
  choose({ store }, by) {
    store.isShared = true;
    store.chosen = { by, order: this.#order };
  }
  #isChosen = ({ chosen }, record) => Boolean(chosen && record && record.order <= chosen.order);
  /** A text in UTF-8, as far as it fits. `partOf(at, char)` gives the node of one letter. */
  writeText(view, text, partOf) {
    view.store.isShared = true;
    if (text.length > MOST_WRITTEN) return false;
    let [at, letter] = [0, 0];
    const room = view.length ?? Infinity;
    for (const char of text) {
      const size = widthOf(char);
      if (at + size > room) break;
      this.write(view, at, { node: partOf(letter, char), kind: 'text', size });
      at += size;
      letter += char.length;
    }
    return true;
  }
  /** All of the window comes from one call. False when that is too much to write down. */
  writeAll(view, node) {
    view.store.isShared = true;
    if (view.length === undefined || view.length * view.size > MOST_WRITTEN) return false;
    if (view.length) this.write(view, 0, { node, kind: 'any', size: view.length * view.size });
    return true;
  }
  /** Bytes of one window into another one. They can be the same bytes. */
  copy(from, start, end, into, at) {
    into.store.isShared = true;
    if (end - start > MOST_WRITTEN) return false;
    const moved = new Map();
    const found = [];
    for (let n = start; n < end; n++) found.push(from.store.at.get(from.start + n));
    const by = into.start + at - (from.start + start);
    for (const [n, record] of found.entries()) {
      const place = into.start + at + n;
      if (!record) {
        into.store.at.delete(place);
        continue;
      }
      if (!moved.has(record)) {
        const node = this.#isChosen(from.store, record) ? picked(record.node, from.store.chosen.by) : record.node;
        moved.set(record, { ...record, node, start: record.start + by, order: ++this.#order });
      }
      into.store.at.set(place, moved.get(record));
    }
    return true;
  }
  /** Nobody knows any more what is in this window. */
  clear({ store, start, length, size }) {
    if (length === undefined || length * size >= store.at.size) {
      const end = length === undefined ? Infinity : start + length * size;
      for (const place of store.at.keys()) if (place >= start && place < end) store.at.delete(place);
    } else for (let n = 0; n < length * size; n++) store.at.delete(start + n);
  }

  /**
   * What stands at a byte, read as one kind: { nodes, isWhole, v, by }, or nothing when nobody wrote there. `isWhole`:
   * all of its bytes were written. `v` is the number they give, or nothing when that is not known. `by` is what chose
   * the place of something that was written later, or the place that is read.
   */
  read({ store, start, by = null }, at, kind, little = true) {
    const [name, size] = KINDS[kind ?? 'u8'];
    const first = store.at.get(start + at);
    // Read as it was written, which is what most programs do.
    if (first?.start === start + at && first.kind === kind && first.little === little && isStill(store.at, first))
      return {
        nodes: [first.node],
        isWhole: true,
        v: numberOf(first),
        by: this.#isChosen(store, first) ? store.chosen.by : by,
      };
    spend(size);
    const records = Array.from({ length: size }, (_, n) => store.at.get(start + at + n));
    if (!by && !records.some(Boolean)) return null;
    const bytes = records.map((record, n) => (record ? bytesOf(record)?.[start + at + n - record.start] : 0));
    const isKnown = bytes.every((byte) => byte !== undefined);
    if (isKnown) for (const [n, byte] of bytes.entries()) scratch.setUint8(n, byte);
    return {
      nodes: this.#nodesIn(records),
      isWhole: records.every(Boolean),
      v: isKnown ? scratch[`get${name}`](0, little) : undefined,
      by: records.some((record) => this.#isChosen(store, record)) ? store.chosen.by : by,
    };
  }
  /** Element -> what read() gives, for each one that was written to. For all, if a reading chose the window. */
  *elements(view) {
    const { store, start, length, kind, size } = view;
    const places = new Set();
    if (length !== undefined && (view.by ? length <= MOST_WRITTEN : length * size < store.at.size))
      for (let n = 0; n < length; n++) places.add(n);
    else
      for (const place of store.at.keys())
        if (place >= start && !(place >= start + length * size)) places.add(Math.floor((place - start) / size));
    for (const n of [...places].sort((a, b) => a - b)) {
      const found = this.read(view, n * size, kind);
      if (found) yield [n, found];
    }
  }
  /**
   * The bytes of a window: { bytes, records }, a record for each byte that was written, or nothing when some are not
   * known. Those that nobody wrote are 0.
   */
  contentOf({ store, start, length, size }) {
    const count = length * size;
    if (!(count <= MOST_WRITTEN)) return null;
    spend(count);
    const bytes = new Uint8Array(count);
    const records = Array(count);
    const known = new Map();
    for (let n = 0; n < count; n++) {
      const record = store.at.get(start + n);
      if (!record) continue;
      if (!known.has(record)) {
        const node = this.#isChosen(store, record) ? picked(record.node, store.chosen.by) : record.node;
        known.set(record, { all: bytesOf(record), told: { ...record, node } });
      }
      const { all, told } = known.get(record);
      if (!all) return null;
      records[n] = told;
      bytes[n] = all[start + n - record.start];
    }
    return { bytes, records };
  }
  #nodesIn = (records) => [...new Set([...records].filter(Boolean).map(({ node }) => node))];
}
