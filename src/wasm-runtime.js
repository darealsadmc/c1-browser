// What the readable form of a WebAssembly module needs to run. The words in it are these functions, so this file is
// also
// their exact meaning. `runtime` uses nothing from outside of itself: its text can be put behind a script that is
// saved.
//
// Values: i32 is a number from -2^31 to 2^31-1, i64 a BigInt from -2^63 to 2^63-1, v128 a BigInt from 0 to 2^128-1.
// Memory access is load32(address, offset): the address counts without sign, and the offset is added without
// wrapping.
// Bits of a NaN are not kept when it goes through a variable.

// `signatures`: function -> its signature, given when several modules share a table.
export function runtime(given = {}) {
  const { memories = [], tables = [], data = [], elements = [], signatures = new WeakMap() } = given;
  const trap = (why) => {
    throw new WebAssembly.RuntimeError(why);
  };
  const s64 = (x) => BigInt.asIntN(64, x);
  const u64 = (x) => BigInt.asUintN(64, x);
  const f32 = Math.fround;
  const few = new DataView(new ArrayBuffer(16));

  // ---- Memory
  const views = [];
  const viewOf = (n) => {
    const { buffer } = memories[n];
    // Growing gives a memory another buffer.
    if (views[n]?.buffer !== buffer) views[n] = new DataView(buffer);
    return views[n];
  };
  const place = (n, address, offset, size) => {
    const at = (address >>> 0) + offset;
    if (at + size > viewOf(n).byteLength) trap('memory access out of bounds');
    return at;
  };
  const range = (length, from, count, what) => {
    if ((from >>> 0) + (count >>> 0) > length) trap(`${what} access out of bounds`);
    return from >>> 0;
  };
  const accessTo = (n) => {
    const load =
      (size, method) =>
      (address, offset = 0) =>
        viewOf(n)[method](place(n, address, offset, size), true);
    // store32(address, value) or store32(address, offset, value)
    const store = (size, method) => (address, offset, value) => {
      if (value === undefined) [offset, value] = [0, offset];
      viewOf(n)[method](place(n, address, offset, size), value, true);
    };
    const bytes = () => new Uint8Array(memories[n].buffer);
    return {
      load8_s: load(1, 'getInt8'),
      load8_u: load(1, 'getUint8'),
      load16_s: load(2, 'getInt16'),
      load16_u: load(2, 'getUint16'),
      load32: load(4, 'getInt32'),
      load64: load(8, 'getBigInt64'),
      loadf32: load(4, 'getFloat32'),
      loadf64: load(8, 'getFloat64'),
      store8: store(1, 'setInt8'),
      store16: store(2, 'setInt16'),
      store32: store(4, 'setInt32'),
      store64: store(8, 'setBigInt64'),
      storef32: store(4, 'setFloat32'),
      storef64: store(8, 'setFloat64'),
      memory_size: () => memories[n].buffer.byteLength / 65536,
      memory_grow: (pages) => {
        try {
          return memories[n].grow(pages >>> 0);
        } catch {
          return -1;
        }
      },
      memory_fill: (to, value, count) => {
        const at = range(bytes().length, to, count, 'memory');
        bytes().fill(value, at, at + (count >>> 0));
      },
      memory_init: (segment, to, from, count) => {
        const at = range(bytes().length, to, count, 'memory');
        const first = range(data[segment].length, from, count, 'memory');
        bytes().set(data[segment].subarray(first, first + (count >>> 0)), at);
      },
      memory_copy: (to, from, count, source = n) => {
        const all = new Uint8Array(memories[source].buffer);
        const first = range(all.length, from, count, 'memory');
        const at = range(bytes().length, to, count, 'memory');
        bytes().set(all.slice(first, first + (count >>> 0)), at);
      },
    };
  };
  const drop_data = (segment) => {
    data[segment] = new Uint8Array(0);
  };

  // ---- Tables of functions. A table is { items: [...], most }, a function carries its signature.
  const typed = (signature, f) => {
    if (typeof f === 'function' && !signatures.has(f)) signatures.set(f, signature);
    return f;
  };
  const accessToTable = (n) => {
    const table = tables[n];
    const at = (index) => (index >>> 0 < table.items.length ? index >>> 0 : trap('table index is out of bounds'));
    // The function is looked up after the arguments were calculated, and it has to have this signature.
    const call = (index, signature, ...values) => {
      const f = table.items[at(index)];
      if (f === null) trap('null function');
      if (signatures.get(f) !== signature) trap('function signature mismatch');
      return f(...values);
    };
    return {
      call,
      // With the index behind the arguments, for when it matters what is calculated first.
      call_last: (signature, ...values) => call(values.pop(), signature, ...values),
      get: (index) => table.items[at(index)],
      set: (index, value) => {
        table.items[at(index)] = value;
      },
      size: () => table.items.length,
      grow: (value, count) => {
        const size = table.items.length;
        if (size + (count >>> 0) > Math.min(table.most ?? 1e7, 1e7)) return -1;
        for (let i = 0; i < count >>> 0; i++) table.items.push(value);
        return size;
      },
      fill: (from, value, count) => {
        const first = range(table.items.length, from, count, 'table');
        table.items.fill(value, first, first + (count >>> 0));
      },
      init: (segment, to, from, count) => {
        const first = range(elements[segment].length, from, count, 'table');
        const start = range(table.items.length, to, count, 'table');
        for (let i = 0; i < count >>> 0; i++) table.items[start + i] = elements[segment][first + i];
      },
      copy: (to, from, count, source = n) => {
        const { items } = tables[source];
        const first = range(items.length, from, count, 'table');
        const start = range(table.items.length, to, count, 'table');
        const taken = items.slice(first, first + (count >>> 0));
        for (const [i, f] of taken.entries()) table.items[start + i] = f;
      },
    };
  };
  const drop_elements = (segment) => {
    elements[segment] = [];
  };

  // ---- Vectors and threads: the engine does the instruction itself. `text` is a module in base64 that has only this
  // one
  // in it. A vector goes in and out as two numbers of 64 bits.
  const native = (text, { takes, gives, memory }) => {
    const bytes = Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
    const imports = memory === undefined ? {} : { m: { m: memories[memory] } };
    const { f } = new WebAssembly.Instance(new WebAssembly.Module(bytes), imports).exports;
    return (...values) => {
      if (memory !== undefined) {
        const [address, offset] = values.splice(0, 2);
        const at = (address >>> 0) + offset;
        if (at >= 2 ** 32) trap('memory access out of bounds');
        values.unshift(at | 0);
      }
      const out = f(...values.flatMap((x, n) => (takes[n] === 'v128' ? [s64(x), s64(x >> 64n)] : [x])));
      return gives === 'v128' ? u64(out[0]) | (u64(out[1]) << 64n) : out;
    };
  };

  // ---- Whole numbers
  const count64 = (x, f) => {
    const [high, low] = [Number(u64(x) >> 32n), Number(u64(x) & 0xffffffffn)];
    return BigInt(f(high, low));
  };
  const ctz = (x) => (x | 0 ? 31 - Math.clz32(x & -x) : 32);
  const popcnt = (x) => {
    let n = 0;
    for (let rest = x >>> 0; rest; rest &= rest - 1) n++;
    return n;
  };
  const divisor = (x) => (x ? x : trap('divide by zero'));
  const div_s = (a, b) => (divisor(b) === -1 && a === -(2 ** 31) ? trap('divide result unrepresentable') : (a / b) | 0);
  const div64_s = (a, b) => (divisor(b) === -1n && a === -(2n ** 63n) ? trap('divide result unrepresentable') : a / b);

  // ---- Numbers with a point
  const nearest = (x) => {
    if (!Number.isFinite(x) || Math.abs(x) >= 2 ** 52) return x;
    const down = Math.floor(x);
    const rest = x - down;
    const whole = rest < 0.5 || (rest === 0.5 && down % 2 === 0) ? down : down + 1;
    return whole === 0 && (x < 0 || Object.is(x, -0)) ? -0 : whole;
  };
  const isMinus = (x) => {
    few.setFloat64(0, x);
    return few.getUint8(0) > 127;
  };
  const copysign = (x, sign) => (isMinus(x) === isMinus(sign) ? x : -x);
  const whole = (x, low, high) => {
    if (Number.isNaN(x)) trap('float unrepresentable in integer range');
    const cut = Math.trunc(x);
    return cut >= low && cut <= high ? cut : trap('float unrepresentable in integer range');
  };
  const nearestIn = (x, low, high) => (Number.isNaN(x) ? 0 : Math.min(Math.max(Math.trunc(x), low), high));
  // 2^63 - 1 and 2^64 - 1 are no numbers with a point, so the limit is the last one before.
  const [LAST63, LAST64] = [2 ** 63 - 1024, 2 ** 64 - 2048];
  const big = (x, low, last, most) => (x > last ? most : BigInt(nearestIn(x, low, last)));
  // Rounded once: by way of a number with 53 bits it would be rounded twice.
  const f32_from64 = (x) => {
    const minus = x < 0n;
    let n = minus ? -x : x;
    const extra = n.toString(2).length - 40;
    if (extra > 0) {
      const shift = BigInt(extra);
      const isMore = n & ((1n << shift) - 1n);
      n = ((n >> shift) | (isMore ? 1n : 0n)) << shift;
    }
    return f32(minus ? -Number(n) : Number(n));
  };

  return {
    ...(memories.length && accessTo(0)),
    memory: accessTo, // memory(1).load32: of another memory than the first
    table: accessToTable,
    trap,
    typed,
    signatures,
    native,
    drop_data,
    drop_elements,
    s64,
    u64,
    f32,
    // All values are worked out before one is picked, which matters when that can fail.
    select: (a, b, test) => (test ? a : b),
    low32: (x) => Number(BigInt.asIntN(32, x)),
    rotl: (x, n) => (x << n) | (x >>> (32 - (n & 31))),
    rotr: (x, n) => (x >>> n) | (x << (32 - (n & 31))),
    ctz,
    popcnt,
    div_s,
    div_u: (a, b) => (a / divisor(b)) >>> 0,
    rem_s: (a, b) => (a % divisor(b)) | 0,
    rem_u: (a, b) => a % divisor(b),
    shl64: (x, n) => s64(x << (n & 63n)),
    shr64_s: (x, n) => x >> (n & 63n),
    shr64_u: (x, n) => x >> (n & 63n),
    rotl64: (x, n) => s64((u64(x) << (n & 63n)) | (u64(x) >> (64n - (n & 63n)))),
    rotr64: (x, n) => s64((u64(x) >> (n & 63n)) | (u64(x) << (64n - (n & 63n)))),
    clz64: (x) => count64(x, (high, low) => (high ? Math.clz32(high) : 32 + Math.clz32(low))),
    ctz64: (x) => count64(x, (high, low) => (low ? ctz(low) : 32 + ctz(high))),
    popcnt64: (x) => count64(x, (high, low) => popcnt(high) + popcnt(low)),
    div64_s,
    div64_u: (a, b) => a / divisor(b),
    rem64_s: (a, b) => a % divisor(b),
    rem64_u: (a, b) => a % divisor(b),
    nearest,
    copysign,
    trunc_s: (x) => whole(x, -(2 ** 31), 2 ** 31 - 1) | 0,
    trunc_u: (x) => whole(x, 0, 2 ** 32 - 1) >>> 0,
    trunc64_s: (x) => BigInt(whole(x, -(2 ** 63), LAST63)),
    trunc64_u: (x) => BigInt(whole(x, 0, LAST64)),
    trunc_sat_s: (x) => nearestIn(x, -(2 ** 31), 2 ** 31 - 1) | 0,
    trunc_sat_u: (x) => nearestIn(x, 0, 2 ** 32 - 1) >>> 0,
    trunc64_sat_s: (x) => big(x, -(2 ** 63), LAST63, 2n ** 63n - 1n),
    trunc64_sat_u: (x) => big(x, 0, LAST64, 2n ** 64n - 1n),
    f32_from64,
    // The same bits read as another type.
    bits_of_f32: (x) => {
      few.setFloat32(0, x);
      return few.getInt32(0);
    },
    bits_of_f64: (x) => {
      few.setFloat64(0, x);
      return few.getBigInt64(0);
    },
    f32_of_bits: (x) => {
      few.setInt32(0, x);
      return few.getFloat32(0);
    },
    f64_of_bits: (x) => {
      few.setBigInt64(0, x);
      return few.getFloat64(0);
    },
  };
}
export const RUNTIME_NAMES = Object.keys(runtime({ memories: [{ buffer: new ArrayBuffer(0) }] }));
