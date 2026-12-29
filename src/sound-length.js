// How long a sound is, as its own bytes say, without unpacking it. A small file of silence can unpack to hours, so
// nothing is unpacked before this is known.
const text = (bytes, from, size) => String.fromCharCode(...bytes.subarray(from, from + size));
const viewOf = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

function flac(bytes, v) {
  const rate = v.getUint32(18) >>> 12;
  const samples = (v.getUint8(21) & 15) * 2 ** 32 + v.getUint32(22);
  return { rate, channels: ((v.getUint8(20) >> 1) & 7) + 1, seconds: samples / rate };
}

// The last page of an Ogg file says how many samples there were until then.
function ogg(bytes, v) {
  const first = 27 + v.getUint8(26);
  const isOpus = text(bytes, first, 8) === 'OpusHead';
  if (!isOpus && text(bytes, first + 1, 6) !== 'vorbis') return undefined;
  const channels = v.getUint8(first + (isOpus ? 9 : 11));
  const rate = isOpus ? 48_000 : v.getUint32(first + 12, true);
  for (let at = bytes.length - 27; at >= 0; at--)
    if (bytes[at] === 0x4f && text(bytes, at, 4) === 'OggS')
      return { rate, channels, seconds: (v.getUint32(at + 6, true) + v.getUint32(at + 10, true) * 2 ** 32) / rate };
  return undefined;
}

const RATES = [44_100, 48_000, 32_000];
const KBITS = [
  [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
];
function mp3(bytes, v) {
  let at = 0;
  if (text(bytes, 0, 3) === 'ID3') at = 10 + [6, 7, 8, 9].reduce((size, n) => size * 128 + (v.getUint8(n) & 127), 0);
  const head = v.getUint32(at);
  if (head >>> 21 !== 0x7ff) return undefined;
  const version = (head >>> 19) & 3; // 3 is the first one, 2 the second, 0 half of that
  const isFirst = version === 3;
  const rate = RATES[(head >>> 10) & 3] / (isFirst ? 1 : version === 2 ? 2 : 4);
  const channels = (head >>> 6) & 3 ? (((head >>> 6) & 3) === 3 ? 1 : 2) : 2;
  // An encoder that changes the rate of its bits writes how many frames there are.
  const more = at + 4 + (isFirst ? (channels === 1 ? 17 : 32) : channels === 1 ? 9 : 17);
  if (['Xing', 'Info'].includes(text(bytes, more, 4)) && v.getUint32(more + 4) & 1)
    return { rate, channels, seconds: (v.getUint32(more + 8) * (isFirst ? 1152 : 576)) / rate };
  const bits = KBITS[isFirst ? 0 : 1][(head >>> 12) & 15] * 1000;
  return { rate, channels, seconds: ((bytes.length - at) * 8) / bits };
}

// The head of all tracks says how many parts a second has, and how many of them there are.
function mp4(bytes, v) {
  for (let at = 4; at + 28 <= bytes.length; at++) {
    if (bytes[at] !== 0x6d || text(bytes, at, 4) !== 'mvhd') continue;
    const isLong = v.getUint8(at + 4) === 1;
    const parts = v.getUint32(at + (isLong ? 24 : 16));
    const length = isLong ? v.getUint32(at + 28) * 2 ** 32 + v.getUint32(at + 32) : v.getUint32(at + 20);
    return { seconds: length / parts };
  }
  return undefined;
}

const READERS = { FLAC: flac, Ogg: ogg, MP3: mp3, M4A: mp4 };

/** { rate, channels, seconds }, or nothing when the bytes do not say how long the sound is. */
export function lengthOfSound(format, bytes) {
  try {
    const sound = READERS[format]?.(bytes, viewOf(bytes));
    return sound?.seconds > 0 && Number.isFinite(sound.seconds) ? sound : undefined;
  } catch (e) {
    if (e instanceof RangeError) return undefined;
    throw e;
  }
}
