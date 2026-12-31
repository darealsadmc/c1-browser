// How many frames a moving picture has, counted in its bytes without unpacking them.
const nameAt = (bytes, at) => String.fromCharCode(...bytes.subarray(at, at + 4));
const viewOf = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const colours = (flags) => (flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0);

function gif(bytes) {
  let frames = 0;
  let at = 13 + colours(bytes[10]);
  while (at < bytes.length) {
    if (bytes[at] === 0x2c) {
      frames++;
      at += 11 + colours(bytes[at + 9]);
    } else if (bytes[at] === 0x21) at += 2;
    else break;
    while (bytes[at]) at += bytes[at] + 1;
    at++;
  }
  return frames;
}

// The number stands before the picture itself.
function png(bytes) {
  const v = viewOf(bytes);
  for (let at = 8; at + 12 <= bytes.length; at += 12 + v.getUint32(at)) {
    const name = nameAt(bytes, at + 4);
    if (name === 'acTL') return v.getUint32(at + 8);
    if (name === 'IDAT') return 1;
  }
  return 1;
}

function webp(bytes) {
  const v = viewOf(bytes);
  let frames = 0;
  for (let at = 12; at + 8 <= bytes.length;) {
    if (nameAt(bytes, at) === 'ANMF') frames++;
    const size = v.getUint32(at + 4, true);
    at += 8 + size + (size % 2);
  }
  return frames;
}

const COUNTERS = { GIF: gif, PNG: png, WebP: webp };

/**
 * The number of frames of a picture that moves, or nothing for one that does not. Of a cut file, those that are there.
 */
export function framesOf(format, bytes) {
  const frames = COUNTERS[format]?.(bytes) ?? 1;
  return frames > 1 ? frames : undefined;
}
