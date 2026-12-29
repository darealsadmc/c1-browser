// Bytes that one instruction puts together and reads as a number, such as eight program bytes that are a double. The
// buffers and views it makes for that are made here as well, so that the number comes out.
import { num, isNum } from './flow.js';

const VIEWS = {
  Uint8Array, Int8Array, Uint8ClampedArray, Uint16Array, Int16Array, Uint32Array, Int32Array, Float32Array, Float64Array,
  BigInt64Array, BigUint64Array,
}; // prettier-ignore
const LARGEST = 1 << 16; // Bytes

export class Buffers {
  #made = new Map(); // Number of the call that made it -> a view or a buffer
  #of(f) {
    return f?.[0] === 'result' ? this.#made.get(f[1]) : undefined;
  }
  // Call `n` of the instruction, with its arguments filled in.
  call(n, f) {
    if (f[0] !== 'new' || f[1]?.[0] !== 'global') return;
    const [, [, name], given, ...more] = f;
    if (more.length || !given) return;
    const buffer = given[0] === 'cell' && given[2][1] === 'buffer' ? this.#of(given[1])?.buffer : this.#of(given);
    const isSize = isNum(given) && Number.isInteger(given[1]) && given[1] >= 0 && given[1] <= LARGEST;
    try {
      if (name === 'ArrayBuffer' && isSize) this.#made.set(n, new ArrayBuffer(given[1]));
      else if (name === 'DataView' && buffer instanceof ArrayBuffer) this.#made.set(n, new DataView(buffer));
      else if (VIEWS[name] && buffer instanceof ArrayBuffer) this.#made.set(n, new VIEWS[name](buffer));
      else if (VIEWS[name] && isSize) this.#made.set(n, new VIEWS[name](given[1]));
    } catch (e) {
      if (!(e instanceof RangeError)) throw e; // A length that does not fit the view: the script failed there too
    }
  }
  // Whether a write could be done here. One that cannot leaves the buffer and all its views unknown.
  write([object, key], f) {
    const view = this.#of(object);
    if (!view) return;
    const isEntry = isNum(key) && Number.isInteger(key[1]) && ArrayBuffer.isView(view) && !(view instanceof DataView);
    if (isEntry && isNum(f) && typeof f[1] === typeof view[0]) {
      view[key[1]] = f[1];
      return;
    }
    const { buffer = view } = view;
    for (const [n, other] of this.#made) if ((other.buffer ?? other) === buffer) this.#made.delete(n);
  }
  // What a place in a view holds, or null.
  read([object, key]) {
    const view = this.#of(object);
    if (!ArrayBuffer.isView(view) || !isNum(key)) return null;
    if (key[1] === 'length' || key[1] === 'byteLength') return view[key[1]] === undefined ? null : num(view[key[1]]);
    return Number.isInteger(key[1]) && view[key[1]] !== undefined ? num(view[key[1]]) : null;
  }
  has(n) {
    return this.#made.has(n);
  }
}
