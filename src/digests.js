// Short numbers that sites make of long values. Knowing the value, one can recognise them.
import { crc32 } from './platform.js';
import { fromBase64, plainBase64 } from './byte-text.js';

const SHIFTS = [
  [7, 12, 17, 22],
  [5, 9, 14, 20],
  [4, 11, 16, 23],
  [6, 10, 15, 21],
];
const SINES = Int32Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32));
const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

export function md5(bytes) {
  const length = (((bytes.length + 8) >> 6) + 1) * 64;
  const padded = new Uint8Array(length);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const words = new DataView(padded.buffer);
  words.setUint32(length - 8, bytes.length << 3, true);
  words.setUint32(length - 4, bytes.length >>> 29, true);
  const state = Int32Array.of(0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476);
  for (let block = 0; block < length; block += 64) {
    let [a, b, c, d] = state;
    for (let i = 0; i < 64; i++) {
      const round = i >> 4;
      const mixed = [(b & c) | (~b & d), (d & b) | (~d & c), b ^ c ^ d, c ^ (b | ~d)][round];
      const word = [i, 5 * i + 1, 3 * i + 5, 7 * i][round] % 16;
      const sum = (a + mixed + SINES[i] + words.getInt32(block + word * 4, true)) | 0;
      const shift = SHIFTS[round][i % 4];
      [a, d, c, b] = [d, c, b, (b + ((sum << shift) | (sum >>> (32 - shift)))) | 0];
    }
    state[0] += a;
    state[1] += b;
    state[2] += c;
    state[3] += d;
  }
  return hex(new Uint8Array(state.buffer));
}

function fnv1a(bytes) {
  let h = 0x811c9dc5;
  for (const b of bytes) h = Math.imul(h ^ b, 0x01000193);
  return h >>> 0;
}

const LOOKS = /^([0-9a-f]{8}|[0-9a-f]{32}|[0-9a-f]{40}|[0-9a-f]{64}|[0-9a-f]{128}|-?\d{8,10})$/i;
const BASE64 = { 22: 16, 27: 20, 43: 32, 86: 64 }; // Characters without "=" -> bytes

/** A text that could be a digest, the way digests() writes it, or undefined. */
export function digestIn(text) {
  if (LOOKS.test(text)) return text.toLowerCase();
  const short = plainBase64(text);
  if (!BASE64[short.length] || !/^[\w+/-]+={0,2}$/.test(text)) return undefined;
  const bytes = fromBase64(text);
  return bytes?.length === BASE64[short.length] ? hex(bytes) : undefined;
}

/** The same in words. */
export const DIGESTS = 'MD5, SHA-1, SHA-256, SHA-512, CRC-32 or FNV-1a, in hex, base64 or as a number';
// Every way we know to write the digest of these bytes, in lower case, with the name of the method.
export async function digests(bytes) {
  const out = [['MD5', md5(bytes)]];
  for (const [name, n] of [
    ['CRC-32', crc32(bytes)],
    ['FNV-1a', fnv1a(bytes)],
  ])
    out.push([name, n.toString(16).padStart(8, '0')], [name, String(n)], [name, String(n | 0)]);
  for (const name of ['SHA-1', 'SHA-256', 'SHA-512'])
    out.push([name, hex(new Uint8Array(await crypto.subtle.digest(name, bytes)))]);
  return out;
}
