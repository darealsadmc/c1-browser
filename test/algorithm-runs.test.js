// "Strong" stands on a recorded calculation. So every number of every known algorithm is changed here, one after the
// other: a program that gives something else may never be called the original. test/changed-operators.test.js does the
// same with the operators and variables.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { compile } from '../bench/compile.js';
import { md4, ripemd160 } from '../bench/hashes.js';
import { FAMILIES, KNOWN } from '../src/algorithm-list.js';
import { compareRun } from '../src/algorithm-runs.js';
import { decompile } from '../src/decompile.js';
import { explain } from '../src/explain.js';
import { lift } from '../src/lift.js';
import { below, parse } from '../src/scopes.js';
import { certain, marked, other, recorded, SAMPLES } from './algorithm-samples.js';
import { run, skip } from './hook.js';

// Numbers that are no part of the calculation: `notCompared` names them, and they are all there may be.
const sums = (count) => Array(count).fill('| <0>');
const LETTERS = ['(let i = <0>;', '>>> <0>;'];
const AROUND = {
  MD4: sums(4),
  MD5: sums(4),
  // From where on the words are calculated: with 15 it is a block whose last word is another one.
  'SHA-1': ['(i < <16>)', ...sums(5)],
  'SHA-256': ['(i < <16>)', ...sums(9)],
  'RIPEMD-160': sums(5),
  'RIPEMD-128': sums(4),
  'FNV-1a, 32 bit': LETTERS,
  'FNV-1, 32 bit': LETTERS,
  // With another beginning of the loop the length is no longer that of the rounds.
  'MurmurHash3, 32 bit': ['let h = <7>;', '>>> <0>;'],
  // 16 steps for each letter are the CRC of a text with a zero byte behind each letter.
  'CRC-32, polynomial 0xedb88320': ['(let i = <0>;', '& <255>;', '; n < <8>;', '>>> <0>;'],
  'CRC-32C, polynomial 0x82f63b78': ['(let i = <0>;', '& <255>;', '; n < <8>;', '>>> <0>;'],
  // Which words are the key and which are the text.
  TEA: ['v[<0>];', 'v[<1>];', 'k[<0>])', 'k[<1>])', 'k[<2>])', 'k[<3>])'],
  XTEA: ['v[<0>];', 'v[<1>];'],
};

test('the samples are the real algorithms', () => {
  const digest = (name) => createHash(name).update('abc').digest();
  const wordsOf = (bytes, isLittle) =>
    Array.from({ length: bytes.length / 4 }, (_, n) =>
      isLittle ? bytes.readInt32LE(n * 4) : bytes.readInt32BE(n * 4),
    );
  const result = ([code, [args]]) => new Function(`${code}; return f;`)()(...args);
  const given = (name) => [result(SAMPLES[name])].flat().join(':').split(':').map(Number);
  assert.deepEqual(given('MD5'), wordsOf(digest('md5'), true));
  assert.deepEqual(given('SHA-1'), wordsOf(digest('sha1'), false));
  assert.deepEqual(given('SHA-256'), wordsOf(digest('sha256'), false));
  // Node has no MD4 any more and not everywhere a RIPEMD-160. As RFC 1320 and the paper of RIPEMD-160 print them.
  assert.deepEqual(given('MD4'), wordsOf(Buffer.from('a448017aaf21d8525fc10ae87aa6729d', 'hex'), true));
  const ripemd = Buffer.from('8eb208f7e05d987a9b044a8e98c6b087f15a0bfc', 'hex');
  assert.deepEqual(given('RIPEMD-160'), wordsOf(ripemd, true));
  const short = Buffer.from('c14a12199c66e4ba84636b0f69144c77', 'hex');
  assert.deepEqual(given('RIPEMD-128'), wordsOf(short, true));
});

for (const [name, [source, inputs]] of Object.entries(SAMPLES)) {
  test(`${name}: only the original is certain, whichever number is changed`, () => {
    const ast = parse(source);
    const before = inputs.map((args) => recorded(ast, source, args));
    for (const { run } of before) assert.ok(certain(name, run), JSON.stringify(compareRun(name, run)));
    const numbers = [];
    const inList = new Set();
    const visit = (node) => {
      if (node.type === 'Literal' && typeof node.value === 'number') numbers.push(node);
      if (node.type === 'ArrayExpression' && node.elements.length > 20) node.elements.forEach((x) => inList.add(x));
      below(node).forEach(visit);
    };
    visit(ast);
    const all = [...new Set(numbers.map((n) => n.value))];
    let changed = 0;
    const wrong = new Set();
    for (const [n, node] of numbers.entries()) {
      const { value } = node;
      // Of the long lists one change for each number, of all others four.
      const others = [all[(n * 7 + 1) % all.length], value + 1, Math.max(0, value - 1), value ^ (1 << (n % 31))];
      for (const to of new Set(inList.has(node) ? others.slice(0, 2) : others)) {
        if (to === value) continue;
        inputs.forEach((args, k) => {
          let now;
          try {
            now = recorded(ast, source, args, { node, to });
          } catch {
            return; // It stops with an error or never
          }
          if (now.result === before[k].result) return; // Not another algorithm for this input
          changed++;
          const compared = certain(name, now.run);
          if (compared) wrong.add(marked(source, node));
        });
      }
    }
    assert.ok(changed > 8, `${changed} changed programs`);
    // Each one that is left is one of those around, and all of these are there.
    const left = [...wrong].filter((text) => !AROUND[name].some((x) => text.includes(x)));
    assert.deepEqual(left, []);
    assert.equal(wrong.size, AROUND[name].length);
  });
}

test('nothing else is ever certain', () => {
  const names = [...KNOWN.map((k) => k.name), ...FAMILIES.flatMap((f) => f.members.map((m) => m.name))];
  const values = new Set(Array.from({ length: 5000 }, (_, n) => Math.imul(n, 0x9e3779b1) >>> 0));
  for (const name of names) {
    assert.match(compareRun(name, null).notCompared[0], /no recorded run/);
    assert.equal(compareRun(name, { values, lines: new Map(), withConstant: new Map() }).compared, undefined, name);
  }
});

test('the halves of a product belong to its calculation', () => {
  const halves = (x, c) => `((${x} & 65535) * ${c} + ((((${x} >>> 16) * ${c}) & 65535) << 16)) & -1`;
  const known = { 'FNV-1a, 32 bit': 1, 'FNV-1, 32 bit': 1, 'MurmurHash3, 32 bit': 4 };
  for (const [name, count] of Object.entries(known)) {
    const [source, [args]] = SAMPLES[name];
    const PRODUCT = /Math\.imul\((\w), (0x\w{6,})\)/g;
    assert.equal(source.match(PRODUCT).length, count);
    const compared = (change) => {
      const code = source.replace(PRODUCT, (_, x, c) => halves(x, change(Number(c))));
      return compareRun(name, recorded(parse(code), code, args).run).compared;
    };
    assert.ok(
      compared((c) => c),
      name,
    );
    assert.equal(
      compared((c) => c + 2),
      undefined,
      name,
    );
  }
});

test('an instruction can run as often as it wants', () => {
  const [source, [args]] = SAMPLES['FNV-1a, 32 bit'];
  const { run } = recorded(parse(source), source, args);
  run.lines.set('busy', Array(300000).fill([7]));
  assert.match(compareRun('FNV-1a, 32 bit', run).compared, /letters in a row$/);
});

test('one recording can have a cipher with several keys', () => {
  const [key, another, third] = [[11, 22, 33, 44], [111, 222, 333, 444], [9, 8, 7, 0x12345678]]; // prettier-ignore
  const both = (runs) => {
    const lines = new Map();
    for (const [line, times] of runs.flatMap((run) => [...run.lines]))
      lines.set(line, [...(lines.get(line) ?? []), ...times]);
    return { ...runs[0], lines, values: new Set(runs.flatMap((run) => [...run.values])) };
  };
  for (const name of ['TEA', 'XTEA']) {
    const [source] = SAMPLES[name];
    const runOf = (text, from, code = source) => recorded(parse(code), code, [text, from]).run;
    const say = (...runs) => compareRun(name, both(runs)).compared;
    assert.equal(say(runOf([1, 2], key), runOf([5, 6], another)), '2 blocks of 32 rounds', name);
    assert.equal(say(runOf([1, 2], key), runOf([1, 2], another)), '2 blocks of 32 rounds', `${name}, the same text`);
    assert.equal(
      say(runOf([1, 2], key), runOf([5, 6], another), runOf([3, 4], third), runOf([7, 8], key)),
      '4 blocks of 32 rounds',
      `${name}, three keys`,
    );
    // The second run is another calculation.
    const changed = source.replace('>>> 5', '>>> 6');
    assert.notEqual(changed, source);
    assert.equal(say(runOf([1, 2], key), runOf([5, 6], another, changed)), undefined, `${name}, changed`);
  }
});

// Through V8 and the decompiler.
const CHANGES = {
  MD4: [md4, other, ['[3, 7, 11, 19, 3, 5,', '[3, 7, 11, 19, 3, 7,']],
  'RIPEMD-160': [ripemd160, other, ['10, 14, 4, 9, 15, 8, 1, 2, 7,', '10, 14, 4, 9, 15, 8, 1, 7, 2,']],
};
for (const [name, [code, words, change]] of Object.entries(CHANGES)) {
  test(`${name} in a VM is certain, and a copy with one other step is not`, { skip }, async () => {
    const look = async (text) => {
      const { recording } = await run(compile(text, { merged: true }).source([words]), true, null, ['--steps']);
      const lifted = lift(recording.records);
      return decompile(lifted, explain(lifted)).algorithms.map((a) => [
        a.name,
        a.sure,
        a.compared,
        a.notCompared?.length,
      ]);
    };
    const [first] = await look(code);
    assert.deepEqual(first.slice(0, 2), [name, 'strong']);
    assert.match(first[2], /^a block of/);
    const other = code.replace(...change);
    assert.notEqual(other, code);
    const [changed, ...more] = await look(other);
    assert.match(changed[0], new RegExp(name));
    assert.deepEqual([...changed.slice(1), more.length], ['likely', undefined, 1, 0]);
  });
}
