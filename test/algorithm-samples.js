// Programs that calculate the known algorithms, and a run of one that keeps every number, also with one part changed.
import { md4, ripemd128, ripemd160, sha256 } from '../bench/hashes.js';
import { programs } from '../bench/programs.js';
import { tableNamed, valuesOf } from '../src/algorithm-list.js';
import { compareRun } from '../src/algorithm-runs.js';
import { below } from '../src/scopes.js';

const LIMIT = 100000; // Values. A changed loop may never end
/** Runs a program and gives { result, run }: every number it calculated or read, as numbersOf() gives them. */
export function recorded(ast, source, args, change) {
  const text = (node) => {
    if (node === change?.node) return `$(${change.to}, ${numberOf(node)})`;
    let out = '';
    let at = node.start;
    for (const x of below(node).toSorted((a, b) => a.start - b.start)) {
      out += source.slice(at, x.start) + text(x, node);
      at = x.end;
    }
    out += source.slice(at, node.end);
    return WRITTEN.has(node) || !NOTED.test(node.type) ? out : `$(${out}, ${numberOf(node)})`;
  };
  const WRITTEN = new Set();
  const numberOf = (node) => {
    if (!nodes.has(node)) nodes.set(node, nodes.size);
    return nodes.get(node);
  };
  const nodes = new Map();
  const withConstant = new Map();
  const visit = (node) => {
    if (node.type === 'AssignmentExpression') WRITTEN.add(node.left);
    if (node.type === 'UpdateExpression') WRITTEN.add(node.argument);
    if (node.type === 'CallExpression') WRITTEN.add(node.callee);
    for (const key of change?.node === node ? [] : usesOf(node)) {
      if (!withConstant.has(key)) withConstant.set(key, new Set());
      withConstant.get(key).add(numberOf(node));
    }
    below(node).forEach(visit);
  };
  visit(ast);
  const values = new Set();
  const lines = new Map();
  let left = LIMIT;
  const note = (v, line) => {
    if (left-- < 0) throw new Error('too long');
    if (!Number.isInteger(v)) return v;
    values.add(v >>> 0);
    if (!lines.has(line)) lines.set(line, []);
    lines.get(line).push([v >>> 0]);
    return v;
  };
  const f = new Function('$', `${text(ast)}; return f;`)(note);
  // The sign says nothing: a word is the same with and without it.
  const result = JSON.stringify(f(...structuredClone(args))).replace(/-?\d+/g, (n) => Number(n) >>> 0);
  return { result, run: { values, lines, withConstant } };
}
// "+ 5" for `x + 5`, and "* 5" for `Math.imul(x, 5)`.
function usesOf({ type, operator, left, right, arguments: given }) {
  const [does, all] = type === 'CallExpression' ? ['*', given] : type === 'BinaryExpression' ? [operator, [left, right]] : ['', []]; // prettier-ignore
  return all.filter((x) => typeof x.value === 'number').map((x) => `${does} ${x.value >>> 0}`);
}
const NOTED = /^(Assignment|Binary|Call|Member|Unary)Expression$|^Literal$/;

export const abc = (isLittle) => [
  isLittle ? 0x80636261 : 0x61626380,
  ...Array(13).fill(0),
  ...(isLittle ? [24, 0] : [0, 24]),
];
export const other = Array.from({ length: 16 }, (_, n) => Math.imul(n + 3, 0x9e3779b1));
export const SAMPLES = {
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
  // A key of equal words hides which one a round takes, see algorithm-equal-words.test.js.
  XTEA: [programs.xtea.code, [programs.xtea.seen, [[0, 0], [0, 0, 0, 9]]]], // prettier-ignore
};

export const certain = (name, run) =>
  compareRun(name, run).compared && (!name.startsWith('Murmur') || compareRun('MurmurHash3, final mix', run).compared);
/** The program with < > around one part. */
export const marked = (source, { start, end }) =>
  `${source.slice(0, start)}<${source.slice(start, end)}>${source.slice(end)}`.replace(/\s+/g, ' ');
