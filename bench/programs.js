// Functions for bench/compile.js. `is` names the algorithm that src/algorithms.js has to find in them, if any.
// `seen` are the arguments that are recorded, `unseen` others that the decompiled code has to answer as well.
const over = (body) => `function f(s) { ${body.replace('EACH', 'for (let i = 0; i < s.length; i++)')} }`;
const texts = { seen: ['hello world'], unseen: [['c1'], ['another text, longer é'], ['zz']] };
const words = {
  seen: [
    [1, 2],
    [3, 4, 5, 6],
  ],
  unseen: [
    [
      [0, 0],
      [0, 0, 0, 0],
    ],
    [
      [-5, 77],
      [9, 8, 7, 6],
    ],
  ],
};
const words16 = (first) => [[first, -2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]];
const block = { seen: [[128, ...Array(15).fill(0)]], unseen: [words16(1)] };
const md5Table = Array.from({ length: 64 }, (_, n) => Math.floor(Math.abs(Math.sin(n + 1)) * 2 ** 32) | 0);

export const programs = {
  sort: {
    code: `function f(a) { const b = []; for (let i = 0; i < a.length; i++) { const x = a[i]; let j = i - 1;
      while (j >= 0 && b[j] > x) { b[j + 1] = b[j]; j--; } b[j + 1] = x; } return b.join(); }`,
    seen: [[5, 3, 9, 1]],
    unseen: [[[2, 1]], [[4, 4, 1, 0, 12, 3]], [[]]],
  },
  fnv1a: {
    code: over('let h = 0x811c9dc5; EACH { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); } return h >>> 0;'),
    ...texts,
    is: 'FNV-1a',
  },
  fnv1: {
    code: over('let h = 0x811c9dc5; EACH { h = Math.imul(h, 0x01000193); h = h ^ s.charCodeAt(i); } return h >>> 0;'),
    ...texts,
    is: 'FNV-1',
  },
  // The multiplication as shifts, as many copies of it are written.
  fnvShifts: {
    code: over(`let h = 0x811c9dc5; EACH { h ^= s.charCodeAt(i);
      h += (h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24); } return h >>> 0;`),
    ...texts,
    is: 'FNV-1a',
  },
  murmur3: {
    code: over(`let h = 7; let k = 0; EACH { k = s.charCodeAt(i);
      k = Math.imul(k, 0xcc9e2d51); k = (k << 15) | (k >>> 17); k = Math.imul(k, 0x1b873593);
      h ^= k; h = (h << 13) | (h >>> 19); h = (Math.imul(h, 5) + 0xe6546b64) | 0; }
      h ^= s.length; h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b); h ^= h >>> 13;
      h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16; return h >>> 0;`),
    ...texts,
    is: 'MurmurHash3',
  },
  djb2: {
    code: over('let h = 5381; EACH { h = ((h << 5) + h + s.charCodeAt(i)) | 0; } return h;'),
    ...texts,
    is: 'djb2',
  },
  tea: {
    code: `function f(v, k) { let a = v[0]; let b = v[1]; let sum = 0; for (let i = 0; i < 32; i++) {
      sum = (sum + 0x9e3779b9) | 0;
      a = (a + (((b << 4) + k[0]) ^ (b + sum) ^ ((b >>> 5) + k[1]))) | 0;
      b = (b + (((a << 4) + k[2]) ^ (a + sum) ^ ((a >>> 5) + k[3]))) | 0; } return a + ':' + b; }`,
    ...words,
    is: 'TEA',
  },
  xtea: {
    code: `function f(v, k) { let a = v[0]; let b = v[1]; let sum = 0; for (let i = 0; i < 32; i++) {
      a = (a + ((((b << 4) ^ (b >>> 5)) + b) ^ (sum + k[sum & 3]))) | 0; sum = (sum + 0x9e3779b9) | 0;
      b = (b + ((((a << 4) ^ (a >>> 5)) + a) ^ (sum + k[(sum >>> 11) & 3]))) | 0; } return a + ':' + b; }`,
    ...words,
    is: 'XTEA',
  },
  crc32: {
    code: over(`let c = -1; EACH { c ^= s.charCodeAt(i) & 255; for (let n = 0; n < 8; n++) {
      if (c & 1) { c = (c >>> 1) ^ 0xedb88320; } else { c = c >>> 1; } } } return (c ^ -1) >>> 0;`),
    ...texts,
    is: 'CRC-32',
  },
  // One block of 64 bytes, given as 16 words. Real copies fill up the text before this.
  md5: {
    code: `function f(m) { const k = [${md5Table}]; const r = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
      let a = 0x67452301; let b = 0xefcdab89 | 0; let c = 0x98badcfe | 0; let d = 0x10325476;
      for (let i = 0; i < 64; i++) { let x = 0; let g = i;
        if (i < 16) { x = (b & c) | (~b & d); }
        else { if (i < 32) { x = (d & b) | (~d & c); g = (5 * i + 1) & 15; }
          else { if (i < 48) { x = b ^ c ^ d; g = (3 * i + 5) & 15; } else { x = c ^ (b | ~d); g = (7 * i) & 15; } } }
        x = (x + a + k[i] + m[g]) | 0; const s = r[((i >> 4) << 2) + (i & 3)];
        a = d; d = c; c = b; b = (b + ((x << s) | (x >>> (32 - s)))) | 0; }
      return ((a + 0x67452301) | 0) + ':' + ((b + 0xefcdab89) | 0) + ':' + ((c + 0x98badcfe) | 0) + ':' +
        ((d + 0x10325476) | 0); }`,
    ...block,
    is: 'MD5',
  },
  sha1: {
    code: `function f(m) { const w = []; for (let i = 0; i < 80; i++) { let x = 0;
        if (i < 16) { x = m[i]; } else { x = w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]; x = (x << 1) | (x >>> 31); }
        w[i] = x; }
      let a = 0x67452301; let b = 0xefcdab89 | 0; let c = 0x98badcfe | 0; let d = 0x10325476; let e = 0xc3d2e1f0 | 0;
      for (let i = 0; i < 80; i++) { let x = 0;
        if (i < 20) { x = ((b & c) | (~b & d)) + 0x5a827999; }
        else { if (i < 40) { x = (b ^ c ^ d) + 0x6ed9eba1; }
          else { if (i < 60) { x = ((b & c) | (b & d) | (c & d)) + 0x8f1bbcdc; } else { x = (b ^ c ^ d) + 0xca62c1d6; } } }
        x = (((a << 5) | (a >>> 27)) + x + e + w[i]) | 0;
        e = d; d = c; c = (b << 30) | (b >>> 2); b = a; a = x; }
      return ((a + 0x67452301) | 0) + ':' + ((b + 0xefcdab89) | 0) + ':' + ((c + 0x98badcfe) | 0) + ':' +
        ((d + 0x10325476) | 0) + ':' + ((e + 0xc3d2e1f0) | 0); }`,
    ...block,
    is: 'SHA-1',
  },
  // Looks a little like a hash and is none of them.
  sum: {
    code: over('let h = 17; EACH { h = (h * 3 + s.charCodeAt(i)) % 1000; } return h;'),
    ...texts,
  },
};
