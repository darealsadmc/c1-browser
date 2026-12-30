// Which objects show the same bytes, for src/links.js: typed arrays, their buffers and DataViews. Those whose elements
// are of one size share their places. For all others a write to one of them makes the others uncertain.
import { Ref } from './shadow.js';

const ARRAYS = {
  i8: Int8Array,
  u8: Uint8Array,
  clamped: Uint8ClampedArray,
  i16: Int16Array,
  u16: Uint16Array,
  i32: Int32Array,
  u32: Uint32Array,
  f32: Float32Array,
  f64: Float64Array,
}; // prettier-ignore
const one = Object.fromEntries(Object.entries(ARRAYS).map(([kind, Type]) => [kind, new Type(1)]));

/** The entry that a key names: '0', 0 and -0 are one. Any other key stays as it is. */
export function indexOf(key) {
  if (typeof key === 'number') return key === 0 ? 0 : key;
  if (typeof key === 'bigint') return indexOf(String(key));
  if (typeof key !== 'string' || !/^(0|[1-9]\d{0,9})$/.test(key)) return key;
  return Number(key);
}

const CLASS = /^(Int8|Uint8|Uint8Clamped|Int16|Uint16|Int32|Uint32|Float32|Float64)Array$/;
const isObject = (v) => v instanceof Ref && v.what !== 'text';
const sizeOf = ({ what, about }) => (what === 'typed' ? ARRAYS[about]?.BYTES_PER_ELEMENT : undefined);

// Each object that shows bytes of a store is a view of it: { object, start }, where `start` is its first byte. The
// first typed array of a store is the one whose places all views of the same size use. `start` is undefined for all
// others, whose places are their own.
export class ViewsOfBytes {
  #of = new Map(); // Number of an object -> its view
  // The object whose places these are.
  get(object) {
    const view = this.#of.get(object.id);
    return view?.start === undefined ? object : view.store.home;
  }
  entry(object, key) {
    const view = this.#of.get(object.id);
    if (view?.start === undefined || typeof key !== 'number') return key;
    return key + (view.start - view.store.start) / sizeOf(object);
  }
  /** The other objects with these bytes. `isEntry`: without those that share its places, for a write to one of them. */
  others(object, { isEntry = false } = {}) {
    const view = this.#of.get(object.id);
    if (!view || view.store.views.length === 1) return [];
    const isSame = (v) => isEntry && v.start !== undefined && view.start !== undefined;
    return view.store.views.filter((v) => v !== view && !isSame(v)).map((v) => v.object);
  }
  /** What an element holds when `v` was written into it. */
  kept({ what, about }, v) {
    const cell = what === 'typed' && one[about];
    if (!cell || typeof v !== 'number') return v;
    cell[0] = v;
    return cell[0];
  }

  // Each of these gives the objects of which nothing is certain any more.
  /** `v` is `from.subarray(first)`. */
  part(from, first, v) {
    if (!isObject(from) || !isObject(v)) return [];
    const { store, start } = this.#of.get(from.id) ?? this.#add(this.#newStore(), from, 0);
    const isKnown = start !== undefined && (first === undefined || (Number.isInteger(first) && first >= 0));
    return this.#join(store, v, isKnown ? start + (first ?? 0) * sizeOf(from) : undefined);
  }
  /** `v` is `new about(buffer, start)`. */
  made(v, buffer, start, about) {
    if (!isObject(v) || buffer.what === 'typed' || (about !== 'DataView' && !CLASS.test(about))) return [];
    const { store } = this.#of.get(buffer.id) ?? this.#add(this.#newStore(), buffer);
    return this.#join(store, v, start === undefined || Number.isInteger(start) ? (start ?? 0) : undefined);
  }
  /** `buffer` is `object.buffer`. */
  behind(object, buffer) {
    const [view, known] = [object, buffer].map(({ id }) => this.#of.get(id));
    if (view && view.store === known?.store) return [];
    if (!view && !known) {
      const store = this.#newStore();
      this.#add(store, object);
      this.#add(store, buffer);
      return [];
    }
    if (view && !known) {
      this.#add(view.store, buffer);
      return [];
    }
    if (!view) return this.#join(known.store, object, undefined);
    // Two stores turn out to be one. Where their views begin in it is not known.
    const all = [...view.store.views, ...known.store.views];
    const store = this.#newStore();
    for (const one of all) this.#add(store, one.object);
    return all.map((v) => v.object);
  }
  #newStore = () => ({ views: [], home: undefined, start: 0 });
  #add(store, object, start) {
    const view = { store, object, start };
    store.views.push(view);
    this.#of.set(object.id, view);
    if (start !== undefined && !store.home) Object.assign(store, { home: object, start });
    return view;
  }
  #join(store, v, start) {
    if (this.#of.has(v.id)) return [];
    const size = sizeOf(v);
    const { home } = store;
    const isFirst = !home && size !== undefined && start !== undefined;
    const fits = home && size === sizeOf(home) && start >= store.start && (start - store.start) % size === 0;
    this.#add(store, v, isFirst || fits ? start : undefined);
    return isFirst || fits ? [] : [v];
  }
}
