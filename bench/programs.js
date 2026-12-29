// Functions for bench/compile.js. `is` names the algorithm that src/algorithms.js has to find in them, if any.
// `seen` are the arguments that are recorded, `unseen` others that the decompiled code has to answer as well.
const over = (body) => `function f(s) { ${body.replace('EACH', 'for (let i = 0; i < s.length; i++)')} }`;
const texts = { seen: ['hello world'], unseen: [['c1'], ['another text, longer é'], ['zz']] };
const words = { seen: [[1, 2], [3, 4, 5, 6]], unseen: [[[0, 0], [0, 0, 0, 0]], [[-5, 77], [9, 8, 7, 6]]] }; // prettier-ignore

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
  // Looks a little like a hash and is none of them.
  sum: {
    code: over('let h = 17; EACH { h = (h * 3 + s.charCodeAt(i)) % 1000; } return h;'),
    ...texts,
  },
};
