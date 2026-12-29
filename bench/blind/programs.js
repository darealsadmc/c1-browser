// What the blind VM protects. The same functions run without it, which gives the right answers.

export const PROGRAMS = {
  checksum: {
    source: `
function main(words, start) {
  let hash = start ^ 0x811c9dc5;
  for (let at = 0; at < words.length; at++) {
    hash = Math.imul(hash ^ words.charCodeAt(at), 0x01000193);
  }
  return hash >>> 0;
}`,
    inputs: [
      ['the quick brown fox', 0],
      ['', 7],
      ['0123456789', 99],
    ],
    unseen: [
      ['another text, never recorded', 5],
      ['z', -1],
    ],
  },
  cipher: {
    source: `
function rounds(left, right, key) {
  let sum = 0;
  for (let round = 0; round < 8; round++) {
    left = (left + ((((right << 4) ^ (right >>> 5)) + right) ^ (sum + key[sum & 3]))) | 0;
    sum = (sum + 0x9e3779b9) | 0;
    right = (right + ((((left << 4) ^ (left >>> 5)) + left) ^ (sum + key[(sum >>> 11) & 3]))) | 0;
  }
  return [left >>> 0, right >>> 0];
}
function hex(number) {
  const digits = '0123456789abcdef';
  let written = '';
  for (let shift = 28; shift >= 0; shift = shift - 4) {
    written = written + digits[(number >>> shift) & 15];
  }
  return written;
}
function main(words, start) {
  const key = [0x13579bdf, 0x2468ace0, start, 0x0badf00d];
  let out = '';
  for (let at = 0; at < words.length; at = at + 2) {
    const second = at + 1 < words.length ? words.charCodeAt(at + 1) : 0;
    const pair = rounds(words.charCodeAt(at), second, key);
    out = out + hex(pair[0]) + hex(pair[1]);
  }
  return out;
}`,
    inputs: [
      ['secret', 1],
      ['abc', 77],
    ],
    unseen: [
      ['other', 3],
      ['', 0],
    ],
  },
  answers: {
    source: `
function weight(word) {
  let sum = 0;
  let at = 0;
  while (true) {
    if (at >= word.length) {
      break;
    }
    const code = word.charCodeAt(at);
    at++;
    if (code === 32) {
      continue;
    }
    sum = (sum * 31 + code) % 65521;
  }
  return sum;
}
function main(words, start) {
  const parts = words.split(',');
  const found = { count: parts.length, kind: typeof start };
  let mark = '';
  for (let at = 0; at < parts.length; at++) {
    const one = weight(parts[at]);
    if (one > 30000 && at !== 1) {
      mark += 'H';
    } else if (one % 2 === 0 || one < start) {
      mark += 'e';
    } else {
      mark += String(one & 7);
    }
  }
  found.mark = mark;
  return JSON.stringify(found);
}`,
    inputs: [
      ['Win32,1920 x 1080,de-DE,8', 400],
      ['one,two,three', 0],
    ],
    unseen: [
      ['Linux,800 x 600,fr,16,none', 90],
      ['', 5],
    ],
  },
};
