// What V8 copies from the constants of a function when its code spells out a list or an object: `{ kind: 1, at: x }`
// is made with `kind` in it, and only `at` is written by a bytecode. A recording has the text of the script, so the
// rest is read there. Which literal of the text a bytecode belongs to is known by what the bytecodes behind it write.
// If two literals fit that hold different constants, or one entry cannot be told, nothing is said.
import { below, isFunction, parse } from './scopes.js';

const MOST_TEXT = 2e6; // Characters of one function
const isMaking = ({ name }) => name === 'CreateArrayLiteral' || name === 'CreateObjectLiteral';
const ONE = { '-': (v) => -v, '+': (v) => +v, '~': (v) => ~v };
const TWO = {
  '+': (a, b) => a + b,
  '-': (a, b) => a - b,
  '*': (a, b) => a * b,
  '/': (a, b) => a / b,
  '|': (a, b) => a | b,
  '&': (a, b) => a & b,
  '^': (a, b) => a ^ b,
  '<<': (a, b) => a << b,
  '>>': (a, b) => a >> b,
  '>>>': (a, b) => a >>> b,
};
const WRITTEN = { isWritten: true }; // By a bytecode, each time
const HELD = { isHeld: true }; // A constant that is no plain value, such as `[1, 2]` inside of a list
const UNSURE = {};
const isNumber = (x) => typeof x.v === 'number';

/** What V8 does with an entry: { v } for a plain constant, or one of the three above. */
function entryOf(node) {
  switch (node.type) {
    case 'Literal':
      if (node.regex) return WRITTEN;
      return typeof node.value === 'bigint' || node.bigint ? HELD : { v: node.value };
    case 'TemplateLiteral':
      return node.expressions.length ? WRITTEN : { v: node.quasis[0].value.cooked };
    case 'UnaryExpression': {
      if (node.operator === 'void') return WRITTEN;
      const of = entryOf(node.argument);
      if (of === WRITTEN) return WRITTEN;
      if (node.operator === '!' && 'v' in of) return { v: !of.v };
      return isNumber(of) && node.operator in ONE ? { v: ONE[node.operator](of.v) } : UNSURE;
    }
    case 'BinaryExpression': {
      const [a, b] = [entryOf(node.left), entryOf(node.right)];
      if (a === WRITTEN || b === WRITTEN) return WRITTEN;
      return isNumber(a) && isNumber(b) && node.operator in TWO ? { v: TWO[node.operator](a.v, b.v) } : UNSURE;
    }
    case 'ArrayExpression':
    case 'ObjectExpression': {
      const all = [...(entriesOf(node)?.values() ?? [UNSURE])];
      if (all.includes(WRITTEN)) return WRITTEN;
      return all.includes(UNSURE) ? UNSURE : HELD;
    }
    case 'ConditionalExpression':
    case 'LogicalExpression':
    case 'SequenceExpression':
      return below(node).some((n) => entryOf(n) === WRITTEN) ? WRITTEN : UNSURE;
    default:
      return WRITTEN; // It takes something from outside, or makes something
  }
}
const isIndex = (key) => /^(0|[1-9]\d{0,8})$/.test(key);
const isSpread = ({ type }) => type === 'SpreadElement';
const nameOf = ({ key }) => `${key.type === 'Identifier' ? key.name : key.value}`;

// Map key -> entry, or null for a literal with something in it that is not read here.
function entriesOf(node) {
  const entries = new Map();
  if (node.type === 'ArrayExpression') {
    if (node.elements.some((e) => !e || isSpread(e))) return null;
    node.elements.forEach((e, k) => entries.set(k, entryOf(e)));
    return entries;
  }
  let isBehind = false; // A name that is worked out, or `...more`. From there on bytecodes write each entry
  for (const p of node.properties) {
    isBehind ||= isSpread(p) || p.computed;
    if (isSpread(p)) continue;
    if (p.kind !== 'init') return null;
    if (p.computed || (isBehind && nameOf(p) !== '__proto__')) {
      entries.set(Symbol('by its number'), WRITTEN);
      continue;
    }
    const name = nameOf(p);
    const key = isIndex(name) ? Number(name) : name;
    if (name === '__proto__' || entries.has(key)) return null;
    entries.set(key, entryOf(p.value));
  }
  return entries;
}

// The text of a function begins at its parameters, so what stood before them is not known here.
function parseFunction(text) {
  for (const [before, after] of [
    ['', ''],
    ['(function', ')'],
    ['(', ')'],
    ['(async function*', ')'],
    ['(async ', ')'],
  ])
    // prettier-ignore
    try {
      const { body } = parse(`${before}${text}${after}`);
      const isArrow = body.length === 1 && isFunction(body[0].expression);
      return before || isArrow ? body[0].expression : { type: 'Program', body };
    } catch {
      // The next way to write it
    }
  return null;
}
// `[a, 1, ...more, 2]`, and the list that V8 makes of what `f(a, 1, ...more, 2)` passes on: it is made with what stands
// in front of the first `...`, and bytecodes put all others behind it. `behind`: how many do that. Undefined if it
// begins with `...`, since it is made out of that then.
function untilSpread(elements) {
  const first = elements.findIndex((e) => e && isSpread(e));
  if (!first) return undefined;
  const entries = entriesOf({ type: 'ArrayExpression', elements: first < 0 ? elements : elements.slice(0, first) });
  return { kind: 'CreateArrayLiteral', entries, behind: first < 0 ? 0 : elements.slice(first).filter(Boolean).length };
}
function literalsIn(text) {
  const root = parseFunction(text);
  if (!root) return null;
  const found = [];
  const left = [root];
  while (left.length) {
    const node = left.pop();
    if (node.type === 'ArrayExpression' && node.elements.length) found.push(untilSpread(node.elements));
    if (node.type === 'ObjectExpression' && node.properties.length)
      found.push({ kind: 'CreateObjectLiteral', entries: entriesOf(node) });
    if (node.arguments?.slice(0, -1).some(isSpread)) found.push(untilSpread(node.arguments));
    for (const b of below(node)) if (!isFunction(b)) left.push(b);
  }
  return found.filter(Boolean);
}

// What the bytecodes behind a literal write into it: the names, and how many entries by number.
function writtenBehind(code, at, constants) {
  const written = { names: new Set(), count: 0 };
  const register = (i) => {
    if (i?.name === 'Star') return i.operands[0];
    return /^Star\d+$/.test(i?.name) ? `r${i.name.slice(4)}` : null;
  };
  const first = code.findIndex((i) => i.offset === at) + 1;
  const holder = register(code[first]);
  if (!holder) return written;
  for (const i of code.slice(first + 1)) {
    if (register(i) === holder) break;
    if (i.operands[0] !== holder || !/^Define(Named|Keyed)Own|^StaInArrayLiteral$/.test(i.name)) continue;
    if (i.name.startsWith('DefineNamed')) written.names.add(constants[i.operands[1]]);
    else written.count++;
  }
  return written;
}
// Whether exactly what V8 does not hold as a constant is what the bytecodes write.
function fits({ entries, behind = 0 }, { names, count }) {
  const written = [...entries].filter(([, e]) => e === WRITTEN).map(([key]) => key);
  const named = written.filter((key) => typeof key === 'string');
  const byNumber = written.length - named.length + behind;
  return byNumber === count && named.length === names.size && named.every((key) => names.has(key));
}
const spelling = ([key, { v }]) => [key, typeof v, Object.is(v, -0) ? '-0' : `${v}`];

/** Map offset of the bytecode that makes a literal -> Map number of its entries -> { own: [[key, value] …], text }. */
export function literalContents({ at, constants }, text) {
  const code = [...at.values()];
  const makings = code.filter(isMaking);
  const found = new Map();
  if (!makings.length || !text || text.length > MOST_TEXT) return found;
  const literals = literalsIn(text);
  for (const making of literals ? makings : []) {
    const written = writtenBehind(code, making.offset, constants);
    const same = literals.filter((l) => l.kind === making.name);
    if (same.some(({ entries }) => !entries || [...entries.values()].includes(UNSURE))) continue;
    const fitting = same.filter((l) => fits(l, written)).map(({ entries }) => [...entries]);
    const bySize = new Map();
    for (const entries of fitting) {
      const own = entries.filter(([, e]) => e !== WRITTEN);
      const text = own.some(([, e]) => e === HELD) ? null : JSON.stringify(own.map(spelling));
      const before = bySize.get(entries.length);
      if (before && before.text === text) continue;
      bySize.set(entries.length, { text: before ? null : text, own: own.map(([key, { v }]) => [key, v]) });
    }
    found.set(making.offset, bySize);
  }
  return found;
}

const known = new WeakMap(); // Record of a script -> Map function -> its literals
/**
 * Gives [[key, value] …], the entries that a literal has from the start, or null if the text of the script does not say
 * it for sure. `length` is that of a list.
 */
export function literalReader(records) {
  const scripts = records.filter((r) => r.kind === 'ScriptCompiled' && typeof r.fields.source === 'string');
  return (code, offset, length) => {
    // The V8 test program runs one script and gives it no number.
    const compiled = scripts.find(({ fields: f }) => f.script === undefined || f.script === code.script)?.fields;
    if (!compiled) return null;
    if (!known.has(compiled)) known.set(compiled, new Map());
    const key = `${code.start}:${code.end}`;
    const mine = known.get(compiled);
    if (!mine.has(key)) mine.set(key, literalContents(code, compiled.source.slice(code.start, code.end)));
    const all = [...(mine.get(key).get(offset) ?? [])].filter(([size]) => length === undefined || size === length);
    return all.length === 1 && all[0][1].text !== null ? all[0][1].own : null;
  };
}
