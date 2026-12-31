// The browser's version of src/platform.js. The reading code only needs a small part of what Node's Buffer can do.
const utf8 = new TextDecoder('utf-8', { ignoreBOM: true });
const utf16 = new TextDecoder('utf-16le', { ignoreBOM: true });
// Text from character codes. The decoder is far quicker than String.fromCharCode, but replaces halves of pairs.
const join = (units) => {
  const quick = utf16.decode(units);
  if (!quick.includes('\ufffd')) return quick;
  let out = '';
  for (let i = 0; i < units.length; i += 8192) out += String.fromCharCode(...units.subarray(i, i + 8192));
  return out;
};

export class Buffer extends Uint8Array {
  static from(source, encoding, length) {
    if (source instanceof ArrayBuffer) return new Buffer(source, encoding, length); // A view, like Node's
    if (typeof source !== 'string') return new Buffer(source);
    if (encoding === 'hex') return new Buffer(Uint8Array.fromHex(source).buffer);
    if (encoding === 'latin1')
      return new Buffer(Uint8Array.from({ length: source.length }, (_, i) => source.charCodeAt(i)).buffer);
    if (encoding && encoding !== 'utf8') throw new Error(`cannot read ${encoding}`);
    const bytes = new TextEncoder().encode(source);
    return new Buffer(bytes.buffer, bytes.byteOffset, bytes.length);
  }
  static alloc(size) {
    return new Buffer(size);
  }
  static isBuffer(x) {
    return x instanceof Buffer;
  }
  static concat(parts) {
    const out = new Buffer(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) {
      out.set(p, at);
      at += p.length;
    }
    return out;
  }
  // Like Node's: a view on the same memory, not a copy.
  subarray(from = 0, to = this.length) {
    const start = Math.min(from, this.length);
    return new Buffer(this.buffer, this.byteOffset + start, Math.max(0, Math.min(to, this.length) - start));
  }
  #reader;
  #view() {
    return (this.#reader ??= new DataView(this.buffer, this.byteOffset, this.length));
  }
  readUInt32LE(at) {
    return this.#view().getUint32(at, true);
  }
  readBigUInt64LE(at) {
    return this.#view().getBigUint64(at, true);
  }
  readDoubleLE(at) {
    return this.#view().getFloat64(at, true);
  }
  equals(other) {
    return this.length === other.length && this.every((b, i) => b === other[i]);
  }
  toString(encoding = 'utf8') {
    if (encoding === 'hex') return this.toHex();
    if (encoding === 'base64') return this.toBase64();
    // TextDecoder calls Windows-1252 "latin1", which changes 27 characters.
    if (encoding === 'latin1') return join(Uint16Array.from(new Uint8Array(this.buffer, this.byteOffset, this.length)));
    // It also replaces halves of character pairs, and protected scripts keep bytecode in exactly such strings.
    if (encoding === 'utf16le') return join(new Uint16Array(this.slice(0, this.length & ~1).buffer));
    return utf8.decode(this);
  }
}

const TABLE = Uint32Array.from({ length: 256 }, (_, i) => {
  let c = i;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
export function crc32(bytes) {
  let c = -1;
  for (let i = 0; i < bytes.length; i++) c = TABLE[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return ~c >>> 0;
}

// A browser can only unpack without blocking, which happens when somebody looks at a body. Until then it stays packed.
export function unpack() {
  throw new Error('unpacked when it is shown');
}

const NAMES = {
  gzip: ['gzip'],
  'x-gzip': ['gzip'],
  deflate: ['deflate', 'deflate-raw'],
  br: ['brotli', 'br'],
  zstd: ['zstd'],
};
export async function unpackLater(encodings, bytes) {
  let out = bytes;
  for (const encoding of encodings.split(',')) {
    let done = null;
    for (const name of NAMES[encoding] ?? []) {
      try {
        const stream = new Blob([out]).stream().pipeThrough(new DecompressionStream(name));
        done = new Uint8Array(await new Response(stream).arrayBuffer());
        break;
      } catch {}
    }
    if (!done) return null;
    out = done;
  }
  return out;
}

// Asks the browser. Pages at chrome:// addresses may not use fetch().
export const request = (path, responseType = 'json') =>
  new Promise((ok, no) => {
    const r = new XMLHttpRequest();
    r.open('GET', path);
    r.responseType = responseType;
    r.onload = () => (r.response === null ? no(new Error('no answer')) : ok(r.response));
    r.onerror = () => no(new Error('the browser did not answer'));
    r.send();
  });

// Bytes in use, and how many the page can use at all. A worker is not told, so there BOUND counts what is made.
export function memory() {
  const { usedJSHeapSize: used = 0, jsHeapSizeLimit: most = Infinity } = performance.memory ?? {};
  return { used, most };
}
export function collect() {} // A page cannot ask for it
// Nobody tells a page how much of the computer's memory is free, only about how much there is. So one tab keeps a bound
// of its own that follows from that, see src/limit.js. How long it takes is no bound: the view says how far it is, and
// whoever waits can stop it.
export const free = () => Infinity;
export const installed = () => Infinity;
const USUAL = 8; // Gigabytes, where the browser does not say it
const MOST = 12; // V8 has 4 GB for one page or worker, however much there is
const gigabytes = Math.min(MOST, globalThis.navigator?.deviceMemory ?? USUAL);
// Up to 78 bytes were still held for each value that was spent, so 8 GB give at most 2.3 GB of them.
export const BOUND = { megabytes: 150 * gigabytes, spent: 3.75e6 * gigabytes };
// A page is not told how long it computed. The clock is the nearest to it.
export const computed = () => performance.now() / 1000;

/** The analysis in Rust, see src/platform.js. The worker of a VM asks for it, which may wait for a file. */
export const coreAt = () => 'c1-core.wasm';
export function readCore(at) {
  const r = new XMLHttpRequest();
  r.open('GET', at, false);
  r.responseType = 'arraybuffer';
  r.send();
  if (!r.response?.byteLength) throw new Error('there is no c1-core.wasm');
  return r.response;
}
// Bytes that it may hold while it has nothing to do. Nobody can say when the memory of an old one is given back, so the
// same one goes on for as long as a new question still has room in BOUND.
export const CORE_KEEPS = 512 << 20;
