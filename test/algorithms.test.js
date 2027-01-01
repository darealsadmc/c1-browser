// Known algorithms in decompiled code: the right name, how sure it is, and no name for code that only looks like one.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { compile } from '../bench/compile.js';
import { programs } from '../bench/programs.js';
import { tableNamed, valuesOf } from '../src/algorithm-list.js';
import * as inWasm from '../src/algorithms.js';
import { programOf, unrunVm } from './analysis.js';
import { skip as noCore } from './built-core.js';
import { run, skip } from './hook.js';
import { namedByCore } from './named-by-core.js';

/** What the core names, which src/algorithms.js has to name in the same way, as it does it in WASM */
function algorithmsIn(functions, initial = { cells: new Map() }) {
  const found = inWasm.algorithmsIn(functions, initial);
  if (noCore) return found;
  const [named] = namedByCore([{ functions, initial }]);
  const told = (list) => list.map(({ name, sure, missing, changed }) => ({ name, sure, missing, changed }));
  assert.deepEqual(told(found), told(named));
  return named;
}

async function algorithmsOf(code, args) {
  const { recording } = await run(compile(code, { merged: true }).source(args), true, null, ['--steps']);
  const made = programOf(await unrunVm(recording.records));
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

// The numbers and names of the program are in a list that was made before it began.
test('hashes whose constants the VM keeps in a list are named as well', { skip }, async () => {
  const named = async (code, seen) => {
    const { recording } = await run(compile(code, { seed: 23, merged: true, inText: true }).source(seen), true, null, ['--steps']); // prettier-ignore
    return programOf(await unrunVm(recording.records)).algorithms.map((a) => `${a.name} ${a.sure}`);
  };
  for (const name of ['murmur3', 'fnv1a', 'crc32', 'tea', 'sha1']) {
    const { code, seen, is } = programs[name];
    const found = await named(code, seen);
    assert.ok(found.length && found.every((f) => f.startsWith(is) && f.endsWith('strong')), `${name}: ${found}`);
  }
  const { code, seen } = programs.sha1;
  assert.deepEqual(await named(code.replace('0xca62c1d6', '0xca62c1d7'), seen), ['SHA-1 likely']);
  assert.deepEqual(await named(programs.sum.code, programs.sum.seen), []);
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

test('a copy that turns by other distances is not called strong', { skip }, async () => {
  const edit = (name, from, to) => {
    const { code, seen } = programs[name];
    assert.ok(code.includes(from), from);
    return algorithmsOf(code.replace(from, to), seen);
  };
  const sha1 = await edit('sha1', '(a << 5) | (a >>> 27)', '(a << 6) | (a >>> 26)');
  assert.deepEqual(sha1.found, ['SHA-1 likely']);
  assert.deepEqual(sha1.changed, [[{ expected: 'turn by 5', is: 'turn by 6' }]]);
  assert.deepEqual((await edit('md5', '[7, 12, 17, 22,', '[8, 12, 17, 22,')).found, ['MD5 likely']);
  assert.deepEqual((await edit('md5', '[7, 12, 17, 22,', '[12, 7, 17, 22,')).found, ['MD5 likely']);
});

// One block of SHA-256 over sixteen words, as programs write it.
const right = (x, n) => `((${x} >>> ${n}) | (${x} << ${32 - n}))`;
const sha256 = (turns = [7, 18, 17, 19, 6, 11, 25, 2, 13, 22]) => {
  const [t0, t1, t2, t3, e1, e2, e3, a1, a2, a3] = turns;
  const start = SHA2.map((v, n) => `let ${'abcdefgh'[n]} = ${v};`).join(' ');
  return `function f(m) { const k = [${valuesOf(tableNamed('SHA-256'))}]; const w = [];
    for (let i = 0; i < 64; i++) { let x = 0;
      if (i < 16) { x = m[i]; } else { const p = w[i - 15]; const q = w[i - 2];
        x = ((${right('p', t0)} ^ ${right('p', t1)} ^ (p >>> 3)) + w[i - 7] +
          (${right('q', t2)} ^ ${right('q', t3)} ^ (q >>> 10)) + w[i - 16]) | 0; }
      w[i] = x; }
    ${start}
    for (let i = 0; i < 64; i++) {
      const s = (h + (${right('e', e1)} ^ ${right('e', e2)} ^ ${right('e', e3)}) + ((e & f1) ^ (~e & g)) + k[i] + w[i]) | 0;
      const t = ((${right('a', a1)} ^ ${right('a', a2)} ^ ${right('a', a3)}) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      h = g; g = f1; f1 = e; e = (d + s) | 0; d = c; c = b; b = a; a = (s + t) | 0; }
    return ${['a', 'b', 'c', 'd', 'e', 'f1', 'g', 'h'].map((v, n) => `((${v} + ${SHA2[n]}) >>> 0)`).join(" + ':' + ")}; }`.replace(
    'let f =',
    'let f1 =',
  );
};

test('SHA-256 is known by its turns as well', { skip }, async () => {
  const seen = [[0x61626380, ...new Array(14).fill(0), 24]];
  const digest = createHash('sha256').update('abc').digest();
  const result = new Function(`return (${sha256()})(${JSON.stringify(seen[0])})`)();
  assert.equal(result, Array.from({ length: 8 }, (_, n) => digest.readUInt32BE(n * 4)).join(':'));
  assert.deepEqual((await algorithmsOf(sha256(), seen)).found, ['SHA-256 strong']);
  const other = await algorithmsOf(sha256([7, 18, 17, 19, 6, 11, 24, 2, 13, 22]), seen);
  assert.deepEqual(other.found, ['SHA-256 likely']);
});

test('tables are known by what stands in them', () => {
  const crc = (n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
    return c; // With its sign, as programs often keep it
  };
  const initial = (entries) => ({ cells: new Map(entries.map(([n, v]) => [`7.${n}`, v])) });
  const names = (entries) => algorithmsIn([], initial(entries)).map((t) => t.name);
  assert.deepEqual(names([3, 9, 77, 100, 101, 200, 255, 4].map((n) => [n, crc(n)])), ['CRC-32 table']);
  // The first numbers of the S-box and of the constants of MD5 and SHA-256, as the standards print them.
  assert.deepEqual(names([0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5].map((v, n) => [n, v])), ['AES S-box']);
  const md5 = [0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501];
  assert.deepEqual(names(md5.map((v, n) => [n, v])), ['MD5 table']);
  const sha = [0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5];
  assert.deepEqual(names(sha.map((v, n) => [n, v])), ['SHA-256 table']);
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
const turned = (n) => ['|', ['<<', x, ['num', n]], ['>>>', x, ['num', 32 - n]]];
const TURNS = {
  'SHA-1': [1, 5, 30],
  MD4: [3, 5, 7, 9, 11, 13, 15, 19],
  MD5: [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21],
  'RIPEMD-128': [5, 6, 7, 8, 9, 11, 12, 13, 14, 15],
  'RIPEMD-160': [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
  'SHA-256': [30, 19, 10, 26, 21, 7, 25, 14, 15, 13],
  BLAKE2s: [16, 20, 24, 25],
};
const turnsOf = (name) => TURNS[name].map((n) => ({ turn: n }));
// Numbers, operations such as ['<<', 1] on some value, and { turn: 5 } for a word that is turned by five.
const formulaOf = (p) => {
  if (p.turn) return turned(p.turn);
  return Array.isArray(p) ? [p[0], x, typeof p[1] === 'number' ? ['num', p[1]] : p[1]] : ['num', p | 0];
};
const block = (parts) => ({
  pc: 0,
  end: {},
  body: parts.map((p, pc) => ({ pc, to: ['var', `v${pc}`], f: formulaOf(p) })),
});
const listOf = (numbers) => ({ cells: new Map(numbers.map((v, n) => [`7.${n}`, v])) });
const look = (functions, initial) => algorithmsIn(functions.map((parts, n) => ({ name: `f${n}`, blocks: [block(parts)] })), initial); // prettier-ignore
// `all signs`: nothing is missing or another one. Without a run it is likely at most.
const signsOf = (a) => {
  assert.notEqual(a.sure, 'strong', 'nothing was run');
  assert.ok(a.sure === 'possible' || a.notCompared.length, a.name);
  return a.missing.length || a.changed.length || / or (RIP|MD4|BLAKE2s or)/.test(a.name) ? a.sure : 'all signs';
};
const names = (functions, initial) => look(functions, initial).map((a) => `${a.in ?? 'list'} ${a.name}, ${signsOf(a)}`);
const SHA1_TURNS = turnsOf('SHA-1');

test('hashes that begin alike are told apart by all their constants', () => {
  const strong = {
    'SHA-1': [[[...SHA1, ...SHA1_TURNS]]],
    'RIPEMD-160': [[[...RIPEMD160, ...turnsOf('RIPEMD-160')]]],
    'RIPEMD-128': [[[...START, ...ROUNDS, 0x50a28be6, 0x5c4dd124, 0x6d703ef3, ...turnsOf('RIPEMD-128')]]],
    MD4: [[[...START, ...ROUNDS.slice(0, 2), ...turnsOf('MD4')]]],
    MD5: [[[...START, ...turnsOf('MD5')]], listOf(MD5)],
    'SHA-256': [[[...SHA2, ['>>>', 3], ['>>>', 10], ...turnsOf('SHA-256')]], listOf(K256)],
    'SHA-512': [[[...SHA2, ...LOWER]], listOf(K512)],
    'BLAKE2s or BLAKE3': [[[...SHA2, ...turnsOf('BLAKE2s')]]],
  };
  for (const [name, given] of Object.entries(strong)) assert.deepEqual(names(...given), [`f0 ${name}, all signs`]);
  // The numbers of the rounds one by one in the code, in another function, and in a list.
  assert.deepEqual(names([[...START, ...MD5, ...turnsOf('MD5')]]), ['f0 MD5, all signs']);
  assert.deepEqual(names([START, [...MD5, ...turnsOf('MD5')]]), ['f0 MD5, all signs']);
  assert.deepEqual(names([[...START, 0xc3d2e1f0, ...SHA1_TURNS]], listOf([...ROUNDS, 0xca62c1d6])), [
    'f0 SHA-1, all signs',
  ]);
  // A library with several.
  const library = [
    [...START, ...turnsOf('MD5')],
    [...SHA1, ...SHA1_TURNS],
    [...RIPEMD160, ...turnsOf('RIPEMD-160')],
  ];
  assert.deepEqual(names(library, listOf(MD5)), ['f0 MD5, all signs', 'f1 SHA-1, all signs', 'f2 RIPEMD-160, all signs']); // prettier-ignore
});

test('what several hashes share names all of them', () => {
  assert.deepEqual(names([START]), ['f0 MD5, SHA-1, RIPEMD-160, MD4 or RIPEMD-128, likely']);
  assert.deepEqual(names([[...START, 0xc3d2e1f0]]), ['f0 SHA-1 or RIPEMD-160, likely']);
  assert.deepEqual(names([[...START, 0xca62c1d6]]), ['f0 SHA-1, likely']);
  assert.deepEqual(names([SHA2]), ['f0 SHA-256 or BLAKE2s or BLAKE3, likely']);
  // SHA-0 has all constants of SHA-1.
  const [sha0] = look([[...SHA1, { turn: 5 }, { turn: 30 }]]);
  assert.deepEqual([sha0.name, sha0.sure, sha0.missing], ['SHA-1', 'likely', ['turn by 1']]);
});

test('one changed constant is named, and nothing with one is strong', () => {
  const programs = { 'SHA-1': SHA1, 'RIPEMD-160': RIPEMD160, MD5: [...START, ...MD5] };
  for (const [name, numbers] of Object.entries(programs)) {
    for (const [n, expected] of numbers.entries()) {
      const is = (expected ^ (1 << (n % 32))) >>> 0;
      const found = look([[...numbers.with(n, is), ...turnsOf(name)]]);
      const hex = (v) => `0x${v.toString(16)}`;
      assert.equal(found.length, 1, `${name} ${n}`);
      assert.deepEqual([found[0].name, found[0].sure], [name, 'likely'], hex(expected));
      assert.deepEqual(found[0].changed, [{ expected: hex(expected), is: hex(is) }]);
      assert.deepEqual(found[0].missing, [hex(expected)]);
    }
  }
  // In a list as well.
  const [md5] = look([[...START, ...turnsOf('MD5')]], listOf(MD5.with(40, 0x289b7ec7)));
  assert.equal(md5.sure, 'likely');
  assert.deepEqual(md5.changed, [{ entry: 40, expected: '0x289b7ec6', is: '0x289b7ec7' }]);
  // Gone, and nothing like it is there: what is left is in both.
  assert.deepEqual(names([SHA1.slice(0, -1)]), ['f0 SHA-1 or RIPEMD-160, likely']);
});

test('a turn by another distance is named, and nothing with one is strong', () => {
  const SHA256 = [...SHA2, ['>>>', 3], ['>>>', 10]];
  const whole = { 'SHA-1': [SHA1], MD5: [START, MD5], 'SHA-256': [SHA256, K256], 'RIPEMD-160': [RIPEMD160] };
  for (const [name, [numbers, list]] of Object.entries(whole)) {
    const turns = TURNS[name];
    for (const [k, expected] of turns.entries()) {
      const is = [1, 2, 3, 27, 28, 29, 31].find((n) => !turns.includes(n) && n !== expected);
      const changed = turns.with(k, is).map((turn) => ({ turn }));
      const [found, ...more] = look([[...numbers, ...changed]], list && listOf(list));
      assert.deepEqual([found.name, found.sure, more.length], [name, 'likely', 0], `${name} ${expected}`);
      assert.deepEqual(found.missing, [`turn by ${expected}`]);
      assert.deepEqual(found.changed, [{ expected: `turn by ${expected}`, is: `turn by ${is}` }]);
    }
  }
  // All of them are there, and one that does not belong: a copy where one step of many is another one.
  const [more] = look([[...SHA1, ...SHA1_TURNS, { turn: 6 }]]);
  assert.deepEqual([more.sure, more.changed], ['likely', [{ expected: 'no such turn', is: 'turn by 6' }]]);
  // Only one half is another one, so it is no turn at all.
  const [half] = look([[...SHA1, { turn: 1 }, { turn: 30 }, ['<<', 5], ['>>>', 26]]]);
  assert.deepEqual([half.sure, half.missing], ['likely', ['turn by 5']]);
  // Bytes in another order are turned by 8 and 24, which is no other hash.
  assert.deepEqual(names([[...SHA1, ...SHA1_TURNS, { turn: 8 }, { turn: 24 }]]), ['f0 SHA-1, all signs']);
});

test('distances in a list count, in their order', () => {
  const by = ['var', 's'];
  const code = [[...START, ...MD5, ['<<', by], ['>>>', ['-', ['num', 32], by]]]];
  const found = (list) => look(code, listOf(list)).map((a) => [a.name, a.sure, a.missing])[0];
  const steps = [0, 4, 8, 12].flatMap((n) => [0, 1, 2, 3].flatMap(() => TURNS.MD5.slice(n, n + 4)));
  assert.deepEqual(found(TURNS.MD5), ['MD5', 'likely', []]);
  assert.deepEqual(found(steps), ['MD5', 'likely', []]);
  assert.deepEqual(found(TURNS.MD5.with(0, 5).with(4, 7)), ['MD5', 'likely', ['the order of its turns']]);
  assert.deepEqual(found(TURNS.MD5.with(0, 8)), ['MD5', 'likely', ['turn by 7']]);
  // A list without any code that turns by a variable distance says nothing.
  assert.ok(look([[...START, ...MD5]], listOf(TURNS.MD5))[0].missing.length);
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

// Registers that are used again and again, as a machine has them: each statement is [register, formula].
const R = (n) => ['var', `r${n}`];
const N = (n) => ['num', n];
const inRegisters = (...functions) => {
  const blocksOf = (list) => [{ pc: 0, end: {}, body: list.map(([to, f], pc) => ({ pc, to: R(to), f })) }];
  return algorithmsIn(functions.map((list, n) => ({ name: `f${n}`, blocks: blocksOf(list) })));
};
const namesIn = (...functions) => inRegisters(...functions).map((a) => `${a.in} ${a.name}`);
const adler = (by) => [
  [1, N(by)],
  [2, ['%', R(5), R(1)]],
  [1, N(16)],
  [3, ['<<', R(2), R(1)]],
  [1, N(3)],
];
const mulberry = (more) => [
  [1, N(more)],
  [5, ['-', R(5), R(1)]],
  ...[15, 7, 14].flatMap((n) => [
    [1, N(n)],
    [2, ['>>>', R(5), R(1)]],
  ]),
  [1, N(9)],
];
test('small and negative numbers in registers that hold others later are seen', () => {
  assert.deepEqual(namesIn(adler(65521)), ['f0 Adler-32']);
  assert.deepEqual(namesIn(adler(65522)), []);
  assert.deepEqual(namesIn(mulberry(-0x6d2b79f5)), ['f0 mulberry32']);
  assert.deepEqual(namesIn(mulberry(0x6d2b79f5)), []);
});

test('turns in registers are seen in another function than the first numbers of a hash', () => {
  const turnedBy = (n) => [
    [1, N(n)],
    [2, ['<<', R(5), R(1)]],
    [1, N(32 - n)],
    [3, ['>>>', R(5), R(1)]],
    [5, ['|', R(2), R(3)]],
  ];
  const first = SHA1.map((n, k) => [k, N(n)]);
  const missing = (...turns) => inRegisters(first, turns.flatMap(turnedBy))[0].missing;
  assert.deepEqual(missing(1, 5, 30), []);
  assert.deepEqual(missing(1, 6, 30), ['turn by 5']);
});

test('a distance counts by its last five bits', () => {
  const back = (n, by) => ['|', ['<<', x, N(n)], ['>>>', x, N(by)]];
  const found = (...formulas) => {
    const body = [...SHA1.map((n) => N(n | 0)), ...formulas].map((f, pc) => ({ pc, to: R(pc), f }));
    const [a] = algorithmsIn([{ name: 'f', blocks: [{ pc: 0, end: {}, body }] }]);
    return [a.name, a.missing, a.changed];
  };
  assert.deepEqual(found(back(1, -1), back(5, -5), back(30, 34)), ['SHA-1', [], []]);
  const changed = [{ expected: 'turn by 5', is: 'turn by 6' }];
  assert.deepEqual(found(back(1, -1), back(6, -6), back(30, -30)), ['SHA-1', ['turn by 5'], changed]);
  // No turn at all
  assert.deepEqual(found(back(1, -1), back(5, -6), back(30, -30)), ['SHA-1', ['turn by 5'], []]);
});

test('the number of one algorithm is no changed number of another', () => {
  const found = (more) => look([[['*', 0x85ebca77], ['*', 0xc2b2ae3d], ['*', 0x27d4eb2f], 0x165667b1, ['+', more]]]);
  const changed = (more) => found(more).find((a) => a.name === 'xxHash32').changed;
  assert.deepEqual(changed(0x9e3779b9), []); // That of TEA is one bit away
  assert.deepEqual(changed(0x9e3779b3), [{ expected: '0x9e3779b1', is: '0x9e3779b3' }]);
});
