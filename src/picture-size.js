// The width and height of a picture as its own bytes say, without unpacking it. A small file can unpack to a huge one,
// so nothing is drawn before this is known.
const text = (bytes, from, size) => String.fromCharCode(...bytes.subarray(from, from + size));
const viewOf = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const larger = (a, b) => ({ width: Math.max(a.width, b.width), height: Math.max(a.height, b.height) });

const png = (bytes, v) =>
  text(bytes, 12, 4) === 'IHDR' ? { width: v.getUint32(16), height: v.getUint32(20) } : undefined;

// The first frame can be larger than the picture says it is.
function gif(bytes, v) {
  const whole = { width: v.getUint16(6, true), height: v.getUint16(8, true) };
  const flags = bytes[10];
  let at = 13 + (flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0);
  while (bytes[at] === 0x21) {
    at += 2;
    while (bytes[at]) at += bytes[at] + 1;
    at++;
  }
  if (bytes[at] !== 0x2c) return whole;
  const [left, top, width, height] = [1, 3, 5, 7].map((n) => v.getUint16(at + n, true));
  return larger(whole, { width: left + width, height: top + height });
}

// Every frame header says a size. A decoder can use any of them, so the largest counts.
function jpeg(bytes, v) {
  let size;
  let at = 2;
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) break;
    const kind = bytes[at + 1];
    if (kind === 0xff) {
      at++;
      continue;
    }
    if (kind === 0xda || kind === 0xd9) break;
    if (kind >= 0xc0 && kind <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(kind)) {
      const own = { width: v.getUint16(at + 7), height: v.getUint16(at + 5) };
      size = size ? larger(size, own) : own;
    }
    at += 2 + v.getUint16(at + 2);
  }
  return size;
}

function webp(bytes, v) {
  const kind = text(bytes, 12, 4);
  if (kind === 'VP8X') {
    const three = (at) => bytes[at] + bytes[at + 1] * 2 ** 8 + bytes[at + 2] * 2 ** 16 + 1;
    return { width: three(24), height: three(27) };
  }
  if (kind === 'VP8L') {
    const bits = v.getUint32(21, true);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (kind === 'VP8 ') return { width: v.getUint16(26, true) & 0x3fff, height: v.getUint16(28, true) & 0x3fff };
  return undefined;
}

function bmp(bytes, v) {
  if (v.getUint32(14, true) === 12) return { width: v.getUint16(18, true), height: v.getUint16(20, true) };
  return { width: Math.abs(v.getInt32(18, true)), height: Math.abs(v.getInt32(22, true)) };
}

// The largest of those in the file.
function icon(bytes) {
  let size = { width: 0, height: 0 };
  for (let n = 0; n < bytes[4]; n++) {
    const at = 6 + n * 16;
    size = larger(size, { width: bytes[at] || 256, height: bytes[at + 1] || 256 });
  }
  return size;
}

// AVIF keeps the size of each picture and part in a box of its own, `ispe`. A picture made of parts says its own too.
const HEAD = 65_536;
function avif(bytes, v) {
  let size;
  for (let at = 4; at + 16 <= Math.min(bytes.length, HEAD); at++) {
    if (bytes[at] !== 0x69 || text(bytes, at, 4) !== 'ispe') continue;
    const own = { width: v.getUint32(at + 8), height: v.getUint32(at + 12) };
    size = size ? larger(size, own) : own;
  }
  return size;
}

const READERS = { PNG: png, GIF: gif, JPEG: jpeg, WebP: webp, BMP: bmp, ICO: icon, CUR: icon, AVIF: avif };

/** { width, height }, or nothing when the bytes do not say it. */
export function sizeOfPicture(format, bytes) {
  try {
    const size = READERS[format]?.(bytes, viewOf(bytes));
    return size?.width > 0 && size.height > 0 ? size : undefined;
  } catch (e) {
    if (e instanceof RangeError) return undefined; // Cut before its size
    throw e;
  }
}
