// What the reading code needs from its surroundings. The C1 page inside the browser has its own file of this name (interface/platform.js),
// so recording.js, engine.js, cause.js and wire.js run in both places unchanged.
import { Buffer } from 'node:buffer';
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
