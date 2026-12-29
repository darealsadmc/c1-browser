// Numbers and names as WebAssembly writes them. Every error says at which byte of the module it was.

const FATAL = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const LOOSE = new TextDecoder('utf-8', { ignoreBOM: true });

export class ByteReader {
  constructor(bytes, at = 0, end = bytes.length) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.at = at;
    this.end = end;
  }
  get done() {
    return this.at >= this.end;
  }
  fail(why, at = this.at) {
    throw new Error(`${why} at byte 0x${at.toString(16)}`);
  }
  #step(size) {
    const { at } = this;
    if (size < 0 || at + size > this.end) this.fail('The module ends too early');
    this.at += size;
    return at;
  }
  byte() {
    return this.bytes[this.#step(1)];
  }
  take(size) {
    const at = this.#step(size);
    return this.bytes.subarray(at, at + size);
  }
  u32() {
    const from = this.at;
    let value = 0;
    for (let shift = 0; shift < 35; shift += 7) {
      const b = this.byte();
      value += (b & 127) * 2 ** shift;
      if (b < 128) return value < 2 ** 32 ? value : this.fail('A number is too large', from);
    }
    return this.fail('A number is too long', from);
  }
  // Signed, of up to `bits` bits, as a BigInt.
  signed(bits) {
    const from = this.at;
    let value = 0n;
    for (let shift = 0n; shift < bits; shift += 7n) {
      const b = this.byte();
      value |= BigInt(b & 127) << shift;
      if (b < 128) return BigInt.asIntN(Number(shift) + 7, value);
    }
    return this.fail('A number is too long', from);
  }
  s32() {
    return Number(BigInt.asIntN(32, this.signed(32)));
  }
  s64() {
    return BigInt.asIntN(64, this.signed(64));
  }
  // Memories and tables can be counted in 64 bits.
  u64() {
    const from = this.at;
    let value = 0n;
    for (let shift = 0n; shift < 70n; shift += 7n) {
      const b = this.byte();
      value |= BigInt(b & 127) << shift;
      if (b < 128) return value < 1n << 64n ? value : this.fail('A number is too large', from);
    }
    return this.fail('A number is too long', from);
  }
  f32() {
    return this.view.getFloat32(this.#step(4), true);
  }
  f64() {
    return this.view.getFloat64(this.#step(8), true);
  }
  // Names of the outside world have to be UTF-8. Those that a tool added for people may be anything.
  name(isLoose = false) {
    const bytes = this.take(this.u32());
    return (isLoose ? LOOSE : FATAL).decode(bytes);
  }
  // As many of something as the next number says. None takes less than a byte, so a large number cannot fill memory.
  many(read) {
    const count = this.u32();
    if (count > this.end - this.at) this.fail('More entries than bytes');
    return Array.from({ length: count }, (_, n) => read(n));
  }
}

export function u32Bytes(value) {
  const out = [];
  for (let left = value; ;) {
    const b = left % 128;
    left = Math.floor(left / 128);
    out.push(left ? b | 128 : b);
    if (!left) return out;
  }
}
export function signedBytes(value) {
  const out = [];
  for (let left = BigInt(value); ;) {
    const b = Number(left & 127n);
    left >>= 7n;
    const isLast = left === (b & 64 ? -1n : 0n);
    out.push(isLast ? b : b | 128);
    if (isLast) return out;
  }
}
export const nameBytes = (name) => {
  const bytes = [...new TextEncoder().encode(name)];
  return [...u32Bytes(bytes.length), ...bytes];
};
