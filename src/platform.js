// What the reading code needs from its surroundings. The C1 page inside the browser has its own file of this name (interface/platform.js),
// so recording.js, engine.js, cause.js and wire.js run in both places unchanged.
import { Buffer } from 'node:buffer';
import v8 from 'node:v8';
import vm from 'node:vm';
import zlib from 'node:zlib';

export { Buffer };
export const { crc32 } = zlib;

const LIMIT = 256 << 20; // A small answer can unpack into a huge one.
const options = { maxOutputLength: LIMIT };
const UNPACK = {
  gzip: b => zlib.gunzipSync(b, options),
  'x-gzip': b => zlib.gunzipSync(b, options),
  br: b => zlib.brotliDecompressSync(b, options),
  zstd: b => zlib.zstdDecompressSync(b, options),
  // Servers disagree about what this name means.
  deflate: b => {
    try {
      return zlib.inflateSync(b, options);
    } catch {
      return zlib.inflateRawSync(b, options);
    }
  },
};

// Throws when the bytes cannot be unpacked here.
export function unpack(encoding, bytes) {
  if (!UNPACK[encoding]) throw new Error(`cannot unpack ${encoding}`);
  return UNPACK[encoding](bytes);
}
// The same for callers that can wait, as they must in a browser. Gives null when it cannot be done.
export async function unpackLater(encodings, bytes) {
  try {
    return encodings.split(',').reduce((all, encoding) => unpack(encoding, all), bytes);
  } catch {
    return null;
  }
}

// Bytes in use, and how many this process can use at all.
export function memory() {
  const { used_heap_size: heap, external_memory: outside, heap_size_limit: most } = v8.getHeapStatistics();
  return { used: heap + outside, most };
}
let gc;
// Gives back what nobody uses any more, so that memory() tells what is really needed.
export function collect() {
  if (!gc) {
    v8.setFlagsFromString('--expose-gc');
    gc = globalThis.gc ?? vm.runInNewContext('gc');
  }
  gc();
}
// Seconds that this thread has computed.
export function computed() {
  const { user, system } = process.threadCpuUsage?.() ?? process.cpuUsage();
  return (user + system) / 1e6;
}
