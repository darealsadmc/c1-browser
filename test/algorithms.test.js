// Known algorithms in decompiled code: the right name, how sure it is, and no name for code that only looks like one.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compile } from '../bench/compile.js';
import { programs } from '../bench/programs.js';
import { algorithmsIn, tablesIn } from '../src/algorithms.js';
import { decompile } from '../src/decompile.js';
import { explain } from '../src/explain.js';
import { lift } from '../src/lift.js';
import { run, skip } from './hook.js';

async function algorithmsOf(code, args) {
  const { recording } = await run(compile(code, { merged: true }).source(args), true, null, ['--steps']);
  const lifted = lift(recording.records);
  const made = decompile(lifted, explain(lifted));
  return {
    found: made.algorithms.map((a) => `${a.name.replace(/, .*/, '')} ${a.sure}`),
    changed: made.algorithms.map((a) => a.changed),
    code: made.code,
  };
}

test('hashes and ciphers are named in the code', { skip }, async () => {
  for (const [name, { code, seen, is }] of Object.entries(programs)) {
    const { found, code: text } = await algorithmsOf(code, seen);
    const [sure] = found;
    if (!is) assert.deepEqual(found, [], name);
    else assert.equal(sure, `${is} ${is === 'djb2' ? 'possible' : 'strong'}`, name);
    assert.ok(found.every((f) => f.startsWith(is)), `${name}: ${found}`); // prettier-ignore
    if (is) assert.match(text, new RegExp(`// ${is}`));
  }
});

test('a changed copy is not called strong', { skip }, async () => {
  const { code, seen } = programs.murmur3;
  const other = code.replace('0x1b873593', '0x1b873595').replace('0x85ebca6b', '0x85ebca6d');
  assert.notEqual(other, code);
  const { found } = await algorithmsOf(other, seen);
  assert.deepEqual(found, ['MurmurHash3 likely', 'MurmurHash3 possible']);
  const sha1 = await algorithmsOf(programs.sha1.code.replace('0xca62c1d6', '0xca62c1d7'), programs.sha1.seen);
  assert.deepEqual(sha1.found, ['SHA-1 likely']);
  assert.deepEqual(sha1.changed, [[{ expected: '0xca62c1d6', is: '0xca62c1d7' }]]);
});

test('tables are known by what stands in them', () => {
  const crc = (n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
    return c; // With its sign, as programs often keep it
  };
  const initial = (entries) => ({ cells: new Map(entries.map(([n, v]) => [`7.${n}`, v])) });
  const names = (entries) => tablesIn(initial(entries)).map((t) => t.name);
  assert.deepEqual(names([3, 9, 77, 100, 101, 200, 255, 4].map((n) => [n, crc(n)])), ['CRC-32 table']);
  // The first numbers of the S-box and of the constants of MD5 and SHA-256, as the standards print them.
  assert.deepEqual(names([0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5].map((v, n) => [n, v])), ['AES S-box']);
  const md5 = [0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501];
  assert.deepEqual(names(md5.map((v, n) => [n, v])), ['MD5']);
  const sha = [0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5];
  assert.deepEqual(names(sha.map((v, n) => [n, v])), ['SHA-256']);
  // Too few, or one that is wrong.
  assert.deepEqual(names(md5.slice(1).map((v, n) => [n + 1, v])), []);
  assert.deepEqual(names([...md5.slice(1), 1].map((v, n) => [n + 1, v])), []);
});

const START = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476];
const ROUNDS = [0x5a827999, 0x6ed9eba1, 0x8f1bbcdc];
const SHA1 = [...START, 0xc3d2e1f0, ...ROUNDS, 0xca62c1d6];
const RIPEMD160 = [...START, 0xc3d2e1f0, ...ROUNDS, 0xa953fd4e, 0x50a28be6, 0x5c4dd124, 0x6d703ef3, 0x7a6d76e9];
const MD5 = Array.from({ length: 64 }, (_, n) => Math.floor(Math.abs(Math.sin(n + 1)) * 2 ** 32));
// As FIPS 180-4 prints them.
const SHA2 = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
const LOWER = [0xf3bcc908, 0x84caa73b, 0xfe94f82b, 0x5f1d36f1, 0xade682d1, 0x2b3e6c1f, 0xfb41bd6b, 0x137e2179];
const K256 = [0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5];
const K512 = [0x428a2f98, 0xd728ae22, 0x71374491, 0x23ef65cd, 0xb5c0fbcf, 0xec4d3b2f, 0xe9b5dba5, 0x8189dbbc];

const x = ['var', 'x'];
// Numbers, and operations such as ['<<', 1] on some value.
const block = (parts) => ({
  pc: 0,
  end: {},
  body: parts.map((p, pc) => ({ pc, to: ['var', `v${pc}`], f: Array.isArray(p) ? [p[0], x, ['num', p[1]]] : ['num', p | 0] })), // prettier-ignore
});
const listOf = (numbers) => ({ cells: new Map(numbers.map((v, n) => [`7.${n}`, v])) });
const look = (functions, initial) => algorithmsIn(functions.map((parts, n) => ({ name: `f${n}`, blocks: [block(parts)] })), initial); // prettier-ignore
const names = (functions, initial) => look(functions, initial).map((a) => `${a.in ?? 'list'} ${a.name}, ${a.sure}`);
const TURN = ['<<', 1];

test('hashes that begin alike are told apart by all their constants', () => {
  const strong = {
    'SHA-1': [[[...SHA1, TURN]]],
    'RIPEMD-160': [[RIPEMD160]],
    'RIPEMD-128': [[[...START, ...ROUNDS, 0x50a28be6, 0x5c4dd124, 0x6d703ef3]]],
    MD4: [[[...START, ...ROUNDS.slice(0, 2), ['<<', 3], ['<<', 11], ['<<', 19]]]],
    MD5: [[START], listOf(MD5)],
    'SHA-256': [[SHA2], listOf(K256)],
    'SHA-512': [[[...SHA2, ...LOWER]], listOf(K512)],
    'BLAKE2s or BLAKE3': [[[...SHA2, ['>>>', 16], ['>>>', 12], ['>>>', 8], ['>>>', 7]]]],
  };
  for (const [name, given] of Object.entries(strong)) assert.deepEqual(names(...given), [`f0 ${name}, strong`]);
  // The numbers of the rounds one by one in the code, in another function, and in a list.
  assert.deepEqual(names([[...START, ...MD5]]), ['f0 MD5, strong']);
  assert.deepEqual(names([START, MD5]), ['f0 MD5, strong']);
  assert.deepEqual(names([[...START, 0xc3d2e1f0, TURN]], listOf([...ROUNDS, 0xca62c1d6])), ['f0 SHA-1, strong']);
  // A library with several.
  assert.deepEqual(names([START, [...SHA1, TURN], RIPEMD160], listOf(MD5)), ['f0 MD5, strong', 'f1 SHA-1, strong', 'f2 RIPEMD-160, strong']); // prettier-ignore
});

test('what several hashes share names all of them', () => {
  assert.deepEqual(names([START]), ['f0 MD5, SHA-1, RIPEMD-160, MD4 or RIPEMD-128, likely']);
  assert.deepEqual(names([[...START, 0xc3d2e1f0]]), ['f0 SHA-1 or RIPEMD-160, likely']);
  assert.deepEqual(names([[...START, 0xca62c1d6]]), ['f0 SHA-1, likely']);
  assert.deepEqual(names([SHA2]), ['f0 SHA-256 or BLAKE2s or BLAKE3, likely']);
  // SHA-0 has all constants of SHA-1.
  const [sha0] = look([SHA1]);
  assert.deepEqual([sha0.name, sha0.sure, sha0.missing], ['SHA-1', 'likely', ['<< 1']]);
});

test('one changed constant is named, and nothing with one is strong', () => {
  const programs = { 'SHA-1': [...SHA1, TURN], 'RIPEMD-160': RIPEMD160, MD5: [...START, ...MD5] };
  for (const [name, numbers] of Object.entries(programs)) {
    for (const [n, expected] of numbers.entries()) {
      if (expected === TURN) continue;
      const is = (expected ^ (1 << (n % 32))) >>> 0;
      const found = look([numbers.with(n, is)]);
      const hex = (v) => `0x${v.toString(16)}`;
      assert.equal(found.length, 1, `${name} ${n}`);
      assert.deepEqual([found[0].name, found[0].sure], [name, 'likely'], hex(expected));
      assert.deepEqual(found[0].changed, [{ expected: hex(expected), is: hex(is) }]);
      assert.deepEqual(found[0].missing, [hex(expected)]);
    }
  }
  // In a list as well.
  const [md5] = look([START], listOf(MD5.with(40, 0x289b7ec7)));
  assert.equal(md5.sure, 'likely');
  assert.deepEqual(md5.changed, [{ entry: 40, expected: '0x289b7ec6', is: '0x289b7ec7' }]);
  // Gone, and nothing like it is there: what is left is in both.
  assert.deepEqual(names([SHA1.slice(0, -1)]), ['f0 SHA-1 or RIPEMD-160, likely']);
});

// Found by the verifier with whole programs, checked against known digests. RIPEMD-160 has all five start values of
// SHA-1 and three of its four round constants, so neither the fifth nor 0x8f1bbcdc belongs to SHA-1 alone.
const SHARED = [...START, 0xc3d2e1f0, ...ROUNDS];
const NOT_SHA1 = {
  'RIPEMD-160': [0xa953fd4e, 0x50a28be6, 0x5c4dd124, 0x6d703ef3, 0x7a6d76e9],
  'SHA-1 with another last constant': [0xca62c1d7],
};
for (const [name, more] of Object.entries(NOT_SHA1)) {
  test(`${name} is not called SHA-1 for certain`, () => {
    const body = [...SHARED, ...more].map((n, pc) => ({ pc, to: ['var', `v${pc}`], f: ['num', n | 0] }));
    const found = algorithmsIn([{ name: 'f', blocks: [{ pc: 0, end: {}, body }] }]);
    assert.ok(!found.some((a) => a.name === 'SHA-1' && a.sure === 'strong'));
  });
}
