// "Strong" stands on a recorded calculation. So every number of every known algorithm is changed here, one after the
// other: a program that gives something else may never be called the original.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { compile } from '../bench/compile.js';
import { md4, ripemd128, ripemd160, sha256 } from '../bench/hashes.js';
import { programs } from '../bench/programs.js';
import { FAMILIES, KNOWN, tableNamed, valuesOf } from '../src/algorithm-list.js';
import { compareRun } from '../src/algorithm-runs.js';
import { decompile } from '../src/decompile.js';
import { explain } from '../src/explain.js';
import { lift } from '../src/lift.js';
import { below, parse } from '../src/scopes.js';
import { run, skip } from './hook.js';

const LIMIT = 100000; // Values. A changed loop may never end
/** Runs a program and gives { result, values }: every number it calculated or read. */
function recorded(ast, source, args, change) {
  const text = (node) => {
    if (node === change?.node) return `$(${change.to})`;
    let out = '';
    let at = node.start;
    for (const x of below(node).toSorted((a, b) => a.start - b.start)) {
      out += source.slice(at, x.start) + text(x, node);
      at = x.end;
    }
    out += source.slice(at, node.end);
    return WRITTEN.has(node) || !NOTED.test(node.type) ? out : `$(${out})`;
  };
  const WRITTEN = new Set();
  const visit = (node) => {
    if (node.type === 'AssignmentExpression') WRITTEN.add(node.left);
    if (node.type === 'UpdateExpression') WRITTEN.add(node.argument);
    if (node.type === 'CallExpression') WRITTEN.add(node.callee);
    below(node).forEach(visit);
  };
  visit(ast);
  const values = new Set();
  let left = LIMIT;
  const note = (v) => {
    if (left-- < 0) throw new Error('too long');
    if (Number.isInteger(v)) values.add(v >>> 0);
    return v;
  };
  const f = new Function('$', `${text(ast)}; return f;`)(note);
  return { result: JSON.stringify(f(...structuredClone(args))), values };
}
const NOTED = /^(Assignment|Binary|Call|Member|Unary)Expression$|^Literal$/;

const abc = (isLittle) => [isLittle ? 0x80636261 : 0x61626380, ...Array(13).fill(0), ...(isLittle ? [24, 0] : [0, 24])];
const other = Array.from({ length: 16 }, (_, n) => Math.imul(n + 3, 0x9e3779b1));
const SAMPLES = {
  MD4: [md4, [[abc(true)], [other]]],
  MD5: [programs.md5.code, [[abc(true)], [other]]],
  'SHA-1': [programs.sha1.code, [[abc(false)], [other]]],
  'SHA-256': [sha256(valuesOf(tableNamed('SHA-256'))), [[abc(false)], [other]]],
  'RIPEMD-160': [ripemd160, [[abc(true)], [other]]],
  'RIPEMD-128': [ripemd128, [[abc(true)], [other]]],
  'FNV-1a, 32 bit': [programs.fnv1a.code, [['hello world'], ['c1 é']]],
  'FNV-1, 32 bit': [programs.fnv1.code, [['hello world'], ['c1 é']]],
  'MurmurHash3, 32 bit': [programs.murmur3.code, [['hello world'], ['c1 é']]],
  'CRC-32, polynomial 0xedb88320': [programs.crc32.code, [['hello world'], ['c1 é']]],
  'CRC-32C, polynomial 0x82f63b78': [programs.crc32.code.replace('0xedb88320', '0x82f63b78'), [['hello world'], ['c1 é']]], // prettier-ignore
  TEA: [programs.tea.code, [programs.tea.seen]],
  XTEA: [programs.xtea.code, [programs.xtea.seen, programs.xtea.unseen[0]]],
};

const certain = (name, values) =>
  compareRun(name, values).compared &&
  (!name.startsWith('Murmur') || compareRun('MurmurHash3, final mix', values).compared);
const marked = (source, { start, end }) =>
  `${source.slice(0, start)}<${source.slice(start, end)}>${source.slice(end)}`.replace(/\s+/g, ' ');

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
  'MurmurHash3, 32 bit': ['let h = <7>;', ...LETTERS],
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
    for (const { values } of before) assert.ok(certain(name, values), 'the original');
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
          const compared = certain(name, now.values);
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
    assert.equal(compareRun(name, values).compared, undefined, name);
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
