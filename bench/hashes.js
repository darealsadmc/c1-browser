// Hashes over one block of 16 words, written as programs write them, for the check that nothing but the original is
// called certain. Their results are checked against the digests of Node in test/algorithm-runs.test.js.
const list = (numbers) => `[${numbers.join(', ')}]`;
const START = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0];

export const md4 = `function f(m) {
  const s = [3, 7, 11, 19, 3, 5, 9, 13, 3, 9, 11, 15];
  let a = ${START[0]}; let b = ${START[1]}; let c = ${START[2]}; let d = ${START[3]};
  for (let i = 0; i < 48; i++) {
    let x = 0; let g = 0; const r = i >> 4; const q = i & 15;
    if (r === 0) { x = (b & c) | (~b & d); g = q; }
    if (r === 1) { x = ((b & c) | (b & d) | (c & d)) + 0x5a827999; g = ((q & 3) << 2) + (q >> 2); }
    if (r === 2) {
      x = (b ^ c ^ d) + 0x6ed9eba1; g = ((q & 1) << 3) + ((q & 2) << 1) + ((q & 4) >> 1) + ((q & 8) >> 3);
    }
    x = (a + x + m[g]) | 0;
    const n = s[r * 4 + (i & 3)];
    a = d; d = c; c = b; b = (x << n) | (x >>> (32 - n));
  }
  return [(a + ${START[0]}) | 0, (b + ${START[1]}) | 0, (c + ${START[2]}) | 0, (d + ${START[3]}) | 0];
}`;

// prettier-ignore
const WORDS = [
  [
    0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
    7, 4, 13, 1, 10, 6, 15, 3, 12, 0, 9, 5, 2, 14, 11, 8,
    3, 10, 14, 4, 9, 15, 8, 1, 2, 7, 0, 6, 13, 11, 5, 12,
    1, 9, 11, 10, 0, 8, 12, 4, 13, 3, 7, 15, 14, 5, 6, 2,
    4, 0, 5, 9, 7, 12, 2, 10, 14, 1, 3, 8, 11, 6, 15, 13,
  ],
  [
    5, 14, 7, 0, 9, 2, 11, 4, 13, 6, 15, 8, 1, 10, 3, 12,
    6, 11, 3, 7, 0, 13, 5, 10, 14, 15, 8, 12, 4, 9, 1, 2,
    15, 5, 1, 3, 7, 14, 6, 9, 11, 8, 12, 2, 10, 0, 4, 13,
    8, 6, 4, 1, 3, 11, 15, 0, 5, 12, 2, 13, 9, 7, 10, 14,
    12, 15, 10, 4, 1, 5, 8, 7, 6, 2, 13, 14, 0, 3, 9, 11,
  ],
];
// prettier-ignore
const TURNS = [
  [
    11, 14, 15, 12, 5, 8, 7, 9, 11, 13, 14, 15, 6, 7, 9, 8,
    7, 6, 8, 13, 11, 9, 7, 15, 7, 12, 15, 9, 11, 7, 13, 12,
    11, 13, 6, 7, 14, 9, 13, 15, 14, 8, 13, 6, 5, 12, 7, 5,
    11, 12, 14, 15, 14, 15, 9, 8, 9, 14, 5, 6, 8, 6, 5, 12,
    9, 15, 5, 11, 6, 8, 13, 12, 5, 12, 13, 14, 11, 8, 5, 6,
  ],
  [
    8, 9, 9, 11, 13, 15, 15, 5, 7, 7, 8, 11, 14, 14, 12, 6,
    9, 13, 15, 7, 12, 8, 9, 11, 7, 7, 12, 7, 6, 15, 13, 11,
    9, 7, 15, 11, 8, 6, 6, 14, 12, 13, 5, 14, 13, 13, 7, 5,
    15, 5, 8, 11, 14, 14, 6, 14, 6, 9, 12, 9, 12, 5, 15, 8,
    8, 5, 12, 9, 12, 5, 14, 6, 8, 13, 6, 5, 15, 13, 11, 11,
  ],
];
export const ripemd160 = `function f(m) {
  const w = ${list(WORDS.flat())};
  const s = ${list(TURNS.flat())};
  const k = [0, 0x5a827999, 0x6ed9eba1, 0x8f1bbcdc, 0xa953fd4e, 0x50a28be6, 0x5c4dd124, 0x6d703ef3, 0x7a6d76e9, 0];
  const h = ${list(START)};
  const out = [];
  for (let line = 0; line < 2; line++) {
    let a = h[0]; let b = h[1]; let c = h[2]; let d = h[3]; let e = h[4];
    for (let i = 0; i < 80; i++) {
      const r = i >> 4; const p = line ? 4 - r : r; let x = 0;
      if (p === 0) { x = b ^ c ^ d; }
      if (p === 1) { x = (b & c) | (~b & d); }
      if (p === 2) { x = (b | ~c) ^ d; }
      if (p === 3) { x = (b & d) | (c & ~d); }
      if (p === 4) { x = b ^ (c | ~d); }
      x = (a + x + m[w[line * 80 + i]] + k[line * 5 + r]) | 0;
      const n = s[line * 80 + i];
      x = (((x << n) | (x >>> (32 - n))) + e) | 0;
      a = e; e = d; d = (c << 10) | (c >>> 22); c = b; b = x;
    }
    out.push(a); out.push(b); out.push(c); out.push(d); out.push(e);
  }
  return [(h[1] + out[2] + out[8]) | 0, (h[2] + out[3] + out[9]) | 0, (h[3] + out[4] + out[5]) | 0,
    (h[4] + out[0] + out[6]) | 0, (h[0] + out[1] + out[7]) | 0];
}`;

// Four rounds, and in the second line the functions the other way round.
export const ripemd128 = `function f(m) {
  const w = ${list(WORDS.flatMap((line) => line.slice(0, 64)))};
  const s = ${list(TURNS.flatMap((line) => line.slice(0, 64)))};
  const k = [0, 0x5a827999, 0x6ed9eba1, 0x8f1bbcdc, 0x50a28be6, 0x5c4dd124, 0x6d703ef3, 0];
  const h = ${list(START.slice(0, 4))};
  const out = [];
  for (let line = 0; line < 2; line++) {
    let a = h[0]; let b = h[1]; let c = h[2]; let d = h[3];
    for (let i = 0; i < 64; i++) {
      const r = i >> 4; const p = line ? 3 - r : r; let x = 0;
      if (p === 0) { x = b ^ c ^ d; }
      if (p === 1) { x = (b & c) | (~b & d); }
      if (p === 2) { x = (b | ~c) ^ d; }
      if (p === 3) { x = (b & d) | (c & ~d); }
      x = (a + x + m[w[line * 64 + i]] + k[line * 4 + r]) | 0;
      const n = s[line * 64 + i];
      a = d; d = c; c = b; b = (x << n) | (x >>> (32 - n));
    }
    out.push(a); out.push(b); out.push(c); out.push(d);
  }
  return [(h[1] + out[2] + out[7]) | 0, (h[2] + out[3] + out[4]) | 0, (h[3] + out[0] + out[5]) | 0,
    (h[0] + out[1] + out[6]) | 0];
}`;

export const sha256 = (table) => `function f(m) {
  const k = ${list(table)};
  const w = [];
  const right = (x, n) => (x >>> n) | (x << (32 - n));
  for (let i = 0; i < 64; i++) {
    if (i < 16) { w[i] = m[i] | 0; continue; }
    const p = w[i - 15]; const q = w[i - 2];
    const s = right(p, 7) ^ right(p, 18) ^ (p >>> 3); const t = right(q, 17) ^ right(q, 19) ^ (q >>> 10);
    w[i] = (s + w[i - 7] + t + w[i - 16]) | 0;
  }
  let a = 0x6a09e667; let b = 0xbb67ae85; let c = 0x3c6ef372; let d = 0xa54ff53a;
  let e = 0x510e527f; let g = 0x9b05688c; let h = 0x1f83d9ab; let j = 0x5be0cd19;
  for (let i = 0; i < 64; i++) {
    const s = (j + (right(e, 6) ^ right(e, 11) ^ right(e, 25)) + ((e & g) ^ (~e & h)) + k[i] + w[i]) | 0;
    const t = ((right(a, 2) ^ right(a, 13) ^ right(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
    j = h; h = g; g = e; e = (d + s) | 0; d = c; c = b; b = a; a = (s + t) | 0;
  }
  return [(a + 0x6a09e667) | 0, (b + 0xbb67ae85) | 0, (c + 0x3c6ef372) | 0, (d + 0xa54ff53a) | 0,
    (e + 0x510e527f) | 0, (g + 0x9b05688c) | 0, (h + 0x1f83d9ab) | 0, (j + 0x5be0cd19) | 0];
}`;
