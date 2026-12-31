// What a file is, from its own bytes. The Content-Type is only what the server says, and scripts hide data in pictures.
import { framesOf } from './picture-frames.js';
import { sizeOfPicture } from './picture-size.js';

const at = (from, text) => (bytes) => [...text].every((letter, n) => bytes[from + n] === letter.charCodeAt(0));
const begins =
  (...numbers) =>
  (bytes) =>
    numbers.every((b, n) => bytes[n] === b);
const all = (...tests) => (bytes) => tests.every((test) => test(bytes)); // prettier-ignore
const number = (bytes, from) =>
  bytes[from] + bytes[from + 1] * 256 + bytes[from + 2] * 65_536 + bytes[from + 3] * 2 ** 24;

// `BM` alone is how a text can begin. The size of its second header is one of a few.
const isBmp = (bytes) => [12, 40, 52, 56, 64, 108, 124].includes(number(bytes, 14));
const isIcon = (bytes) => bytes[4] > 0 && bytes[5] === 0 && [0, 1].includes(bytes[9]);
// A frame of layer 3 with a bit rate and a sample rate that exist.
const isMp3 = ([a, b, c]) =>
  a === 0xff && [0xe2, 0xe3, 0xf2, 0xf3, 0xfa, 0xfb].includes(b) && c >> 4 > 0 && c >> 4 < 15 && ((c >> 2) & 3) < 3;
const isTrueType = (bytes) => bytes[4] === 0 && bytes[5] > 0 && bytes[5] < 64 && bytes[12] >= 0x20 && bytes[12] < 0x7f;

// [kind, format, media type, what its Content-Type can be, test]. The first that fits counts. The kinds are the words
// of the list of requests.
const FORMATS = [
  ['image', 'PNG', 'image/png', /png/, begins(0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10)],
  ['image', 'JPEG', 'image/jpeg', /jpe?g/, begins(0xff, 0xd8, 0xff)],
  ['image', 'GIF', 'image/gif', /gif/, at(0, 'GIF8')],
  ['image', 'WebP', 'image/webp', /webp/, all(at(0, 'RIFF'), at(8, 'WEBP'))],
  ['image', 'AVIF', 'image/avif', /avif/, (b) => at(4, 'ftypavif')(b) || at(4, 'ftypavis')(b)],
  ['image', 'HEIF', 'image/heic', /hei[cf]/, (b) => at(4, 'ftyphei')(b) || at(4, 'ftypmif1')(b)],
  ['image', 'BMP', 'image/bmp', /bmp/, all(at(0, 'BM'), isBmp)],
  ['image', 'ICO', 'image/x-icon', /icon/, all(begins(0, 0, 1, 0), isIcon)],
  ['image', 'CUR', 'image/x-icon', /icon/, all(begins(0, 0, 2, 0), isIcon)],
  ['image', 'TIFF', 'image/tiff', /tiff/, (b) => begins(0x49, 0x49, 42, 0)(b) || begins(0x4d, 0x4d, 0, 42)(b)],
  ['font', 'WOFF2', 'font/woff2', /woff2/, at(0, 'wOF2')],
  ['font', 'WOFF', 'font/woff', /woff(?!2)/, at(0, 'wOFF')],
  ['font', 'OpenType', 'font/otf', /otf|opentype|sfnt/, at(0, 'OTTO')],
  ['font', 'TrueType', 'font/ttf', /ttf|truetype|sfnt/, all(begins(0, 1, 0, 0), isTrueType)],
  ['font', 'font collection', 'font/collection', /collection|ttc/, at(0, 'ttcf')],
  ['media', 'WAV', 'audio/wav', /wav/, all(at(0, 'RIFF'), at(8, 'WAVE'))],
  ['media', 'Ogg', 'audio/ogg', /ogg|opus/, at(0, 'OggS')],
  ['media', 'FLAC', 'audio/flac', /flac/, at(0, 'fLaC')],
  ['media', 'MP3', 'audio/mpeg', /mpeg|mp3/, (b) => at(0, 'ID3')(b) || isMp3(b)],
  ['media', 'M4A', 'audio/mp4', /mp4|m4a/, at(4, 'ftypM4A')],
  ['media', 'AVI', 'video/x-msvideo', /avi|msvideo/, all(at(0, 'RIFF'), at(8, 'AVI '))],
  ['media', 'MP4', 'video/mp4', /mp4|quicktime|m4[av]/, at(4, 'ftyp')],
  ['media', 'MP4 part', 'video/mp4', /mp4|m4s|segment/, (b) => at(4, 'styp')(b) || at(4, 'moof')(b)],
  ['media', 'WebM', 'video/webm', /webm|matroska/, begins(0x1a, 0x45, 0xdf, 0xa3)],
  ['WASM', 'WASM', 'application/wasm', /wasm/, begins(0, 0x61, 0x73, 0x6d)],
  ['document', 'PDF', 'application/pdf', /pdf/, at(0, '%PDF-')],
  ['packed', 'gzip', 'application/gzip', /gzip/, begins(0x1f, 0x8b, 8)],
  ['packed', 'zstd', 'application/zstd', /zstd/, begins(0x28, 0xb5, 0x2f, 0xfd)],
  ['packed', 'ZIP', 'application/zip', /zip/, at(0, 'PK\x03\x04')],
  ['packed', '7z', 'application/x-7z-compressed', /7z/, begins(0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c)],
  ['data', 'SQLite', 'application/vnd.sqlite3', /sqlite/, at(0, 'SQLite format 3\0')],
];
const SOUNDS = ['WAV', 'Ogg', 'FLAC', 'MP3', 'M4A'];

const WORDS = [
  [/javascript|ecmascript/, 'script'],
  [/css/, 'style'],
  [/^image/, 'image'],
  [/font/, 'font'],
  [/^(audio|video)/, 'media'],
  [/html/, 'page'],
  [/json/, 'JSON'],
  [/wasm/, 'WASM'],
  [/^text/, 'text'],
];
/** A Content-Type in one word, `data` for one that says nothing, or nothing without one. */
export const wordOf = (type) =>
  type ? (WORDS.find(([test]) => test.test(type.toLowerCase()))?.[1] ?? 'data') : undefined;

// Kinds whose files have bytes that can be told. When none is found, the file is something else.
const KNOWN = ['image', 'font', 'WASM'];
const isDrawing = (type) => /svg/i.test(type);

// Bytes behind the end of a picture: nothing shows them.
function endOf(format, bytes) {
  if (format === 'WebP') return number(bytes, 4) + 8;
  if (format !== 'PNG') return undefined;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let from = 8; from + 12 <= bytes.length;) {
    const next = from + 12 + v.getUint32(from);
    if (at(from + 4, 'IEND')(bytes)) return next;
    from = next;
  }
  return undefined;
}

/**
 * bytes: the file, or its beginning, type: its Content-Type. Gives { kind, format, type, isSound, width, height,
 * frames,
 * after, says, isOther }: `frames` is there for a picture that moves, `after` bytes follow the end of the picture,
 * `says` is a Content-Type that names another format,
 * and `isOther` tells that it is even another kind of file. Nothing for a file that says of itself no more than its
 * Content-Type does.
 */
export function fileOf(bytes, type = '') {
  if (!bytes?.length) return undefined;
  const word = wordOf(type);
  const says = type.split(';')[0].trim().slice(0, 80);
  const known = FORMATS.find(([, , , , test]) => test(bytes));
  if (!known) return KNOWN.includes(word) && !isDrawing(type) ? { kind: 'data', says, isOther: true } : undefined;
  const [kind, format, media, fits] = known;
  const end = endOf(format, bytes);
  const frames = framesOf(format, bytes);
  return {
    kind,
    format,
    type: media,
    ...(SOUNDS.includes(format) && { isSound: true }),
    ...(kind === 'image' && sizeOfPicture(format, bytes)),
    ...(frames && { frames }),
    ...(end < bytes.length && { after: bytes.length - end }),
    ...(word && word !== 'data' && !fits.test(type.toLowerCase()) && { says, isOther: word !== kind }),
  };
}

const MOST = 40e6; // Pixels of a picture that is drawn: four bytes each
/** Why a picture is not unpacked, or nothing when it can be. */
export function whyNotDrawn({ format, width, height }, most = MOST) {
  if (!width) return `the size of this ${format} cannot be read`;
  return width * height > most ? `${width} × ${height} is too large to draw` : undefined;
}
