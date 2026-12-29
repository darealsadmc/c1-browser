// Which functions of two versions of a script are the same, also when every variable has another name, and the new
// version with the names of the old one.
//
// A function is told by its syntax tree. Its own variables count by the order in which they first appear, those from
// outside as "something from outside", while names of properties, of globals and all constants stay. So another run of
// a minifier changes nothing, and a changed constant is told apart from changed code. src/pairing.js finds what belongs
// together. After that, what was "something from outside" is compared as well: src/belongs.js.
import { align } from './alignment.js';
import { Belongs, codeOf, homeOf } from './belongs.js';
import { Pairing, piecesOf } from './pairing.js';
import { Rewrite } from './rewrite.js';
import { below, isFunction, parse, scopesOf } from './scopes.js';

const SMALL = 14; // Words. Below that, functions are the same by accident
const LONG_NAME = 4; // Letters. A minifier gives shorter names, and those say nothing
const SURE = 0.6; // Of the places of a variable that have to say the same
const VERSIONS = 50; // Of one name, when it is taken: name2, name3 and so on

/**
 * { text, ast, scopes, numbers: Map node -> its place in functions,
 *   functions: [{ node, name, words, exact, shape, size, pieces, calls, holds, locals }] }
 */
export function readCode(text) {
  const ast = parse(text);
  const scopes = scopesOf(ast);
  const inner = [...scopes.parents.keys()].filter(isFunction).sort((a, b) => a.start - b.start || b.end - a.end);
  const nodes = [ast, ...inner];
  const numbers = new Map(nodes.map((node, n) => [node, n]));
  return { text, ast, scopes, numbers, functions: nodes.map((node) => aboutFunction(node, scopes, numbers)) };
}

const nameOf = (node, { parents }) => {
  if (node.type === 'Program') return '(top level)';
  const parent = parents.get(node);
  if (node.id) return node.id.name;
  if (parent.type === 'VariableDeclarator') return parent.id.name;
  if (/^(Property|MethodDefinition|PropertyDefinition)$/.test(parent.type)) {
    return parent.key.name ?? String(parent.key.value ?? '');
  }
  if (parent.type === 'AssignmentExpression') return (parent.left.property ?? parent.left).name;
  return undefined;
};

// What a node does, without what stands in it. A declared function and one in an expression do the same.
const FLAGS = ['prefix', 'computed', 'optional', 'async', 'generator', 'static', 'await', 'delegate', 'method'];
function kindOf(node) {
  const type = node.type === 'FunctionDeclaration' ? 'FunctionExpression' : node.type;
  const flags = FLAGS.filter((flag) => node[flag] === true);
  return [type, node.operator, node.kind, ...flags].filter(Boolean).join(' ');
}
// Which parts a node has, and how many of each. With it, a list of words can only be read as one tree.
const NO_PART = new Set(['loc', 'range', 'regex', 'extra', 'tokens', 'comments']);
function partsOf(node) {
  const parts = Object.entries(node).flatMap(([key, x]) => {
    if (NO_PART.has(key) || (key === 'id' && isFunction(node))) return [];
    if (Array.isArray(x)) return `${key}(${x.map((y) => (y ? '+' : '-')).join('')})`;
    return typeof x?.type === 'string' ? key : [];
  });
  return parts.join(' ');
}

function aboutFunction(node, scopes, numbers) {
  const words = []; // { word, shape, loose, variable? }. `loose`: without the number of its parts
  const calls = [];
  const holds = []; // The functions that stand in this one, as numbers
  const locals = new Map(); // Variable -> its number here
  const outside = new Map();
  const add = (word, shape = word, more = {}) => words.push({ word, shape, loose: shape, ...more });
  const identifier = (x) => {
    if (!scopes.of.has(x)) return add(`.${x.name}`);
    const variable = scopes.of.get(x);
    if (!variable) return add(`global ${x.name}`);
    // Whether it is declared outside or names only itself, a function that calls itself does the same.
    if (isFunction(node) && variable.declared.includes(node.id)) return add('itself', 'itself', { variable });
    if (homeOf(variable) === node) {
      if (!locals.has(variable)) locals.set(variable, locals.size);
      return add(`$${locals.get(variable)}`, `$${locals.get(variable)}`, { variable });
    }
    const code = codeOf(variable);
    if (code && numbers.has(code)) calls.push(numbers.get(code));
    if (!outside.has(variable)) outside.set(variable, outside.size);
    return add(`outside ${outside.get(variable)}`, `outside ${outside.get(variable)}`, { variable });
  };
  const visit = (x) => {
    if (x !== node && isFunction(x)) {
      calls.push(numbers.get(x));
      holds.push(numbers.get(x));
      // A declaration gives its name to a variable of this function.
      if (x.type === 'FunctionDeclaration' && x.id) identifier(x.id);
      return add('function');
    }
    if (x.type === 'Identifier') return identifier(x);
    if (/^Private/.test(x.type)) return add(`.#${x.name ?? x.id?.name}`);
    if (x.type === 'Literal' || x.type === 'TemplateElement') {
      const value = x.regex ? `/${x.regex.pattern}/${x.regex.flags}` : (x.bigint ?? x.value?.raw ?? x.value);
      return add(`${typeof value} ${String(value)}`, 'constant');
    }
    const kind = kindOf(x);
    add(`${kind} ${partsOf(x)}`, `${kind} ${partsOf(x)}`, { loose: kind });
    // { a } is { a: a }, and only says that two names were the same.
    if (x.shorthand) add(`.${x.key.name}`);
    // The name of the function itself is no part of what it does.
    for (const y of below(x)) if (x !== node || y !== x.id) visit(y);
    return undefined;
  };
  visit(node);
  const shape = words.map((w) => w.shape);
  const constants = words.filter((w) => w.shape === 'constant').map((w) => w.word);
  const pieces = piecesOf(words.map((w) => (w.variable && w.word !== 'itself' ? 'variable' : w.loose)));
  for (const c of constants) pieces.set(c, (pieces.get(c) ?? 0) + 1);
  return {
    node,
    name: nameOf(node, scopes),
    words,
    size: words.length,
    exact: words.map((w) => w.word).join('\n'),
    shape: shape.join('\n'),
    pieces,
    calls,
    holds,
    locals: [...locals.keys()],
    kind: node.type === 'Program' ? 'top' : 'function',
  };
}

/**
 * What src/pairing.js gives, and what was compared from outside:
 * { pairs: [{ from, to, state, how, alike, other, open }], removed, added }. The state 'moved' means that only
 * constants are others, 'unclear' that the text is the same and nobody can say whether `open`, variables from outside,
 * belong to each other. `other`: those that do not, which is a change. Both are [{ was, now }].
 */
export function compareCode(a, b) {
  const pairing = new Pairing(a.functions, b.functions);
  pairing.pair(0, 0, 'the script itself');
  const long = (f) => (f.name?.length >= LONG_NAME && f.kind === 'function' ? f.name : undefined);
  pairing.run({ nameOf: long, small: SMALL, moved: 'does the same with other constants' });
  const result = pairing.result();
  return { ...result, pairs: withOutside(a, b, result.pairs) };
}
function withOutside(a, b, pairs) {
  const isSameShape = (p) => p.state !== 'changed';
  // Variable of a -> variable of b -> the pairs where they stand at the same place, and the same the other way.
  const together = [new Map(), new Map()];
  const placesOf = (p) => {
    const [mine, theirs] = [a.functions[p.from].words, b.functions[p.to].words];
    const found = new Map();
    for (const [n, { variable: was, word }] of mine.entries()) {
      const now = theirs[n].variable;
      if (was && now && word.startsWith('outside ')) found.set(was, { was, now });
    }
    return [...found.values()];
  };
  const compared = new Map(pairs.filter(isSameShape).map((p) => [p, placesOf(p)]));
  const note = (map, x, y, p) => {
    if (!map.has(x)) map.set(x, new Map());
    if (!map.get(x).has(y)) map.get(x).set(y, new Set());
    map.get(x).get(y).add(p);
  };
  for (const [p, places] of compared) {
    for (const { was, now } of places) [note(together[0], was, now, p), note(together[1], now, was, p)];
  }
  const countOf = (map, x, isWanted, not) => {
    let count = 0;
    for (const [y, list] of map.get(x) ?? []) if (isWanted(y)) for (const p of list) if (p !== not) count++;
    return count;
  };
  const votes = (v, w, not) => ({
    both: countOf(together[0], v, (y) => y === w, not),
    others: countOf(together[0], v, (y) => y !== w, not) + countOf(together[1], w, (x) => x !== v, not),
  });
  const known = pairs.map((p) => ({ ...p, isSameShape: isSameShape(p) }));
  const belongs = new Belongs(a, b, known, votes);
  return pairs.map((p) => {
    const asked = (compared.get(p) ?? []).map((x) => ({ ...x, answer: belongs.ask(x.was, x.now, p) }));
    const [other, open] = ['no', 'unknown'].map((answer) => asked.filter((x) => x.answer === answer));
    const state = other.length ? 'changed' : open.length && p.state === 'same' ? 'unclear' : p.state;
    return { ...p, state, isSameShape: isSameShape(p), other, open };
  });
}

/**
 * Which variable of `b` is which one of `a`: Map variable -> { of, sure }. In functions with the same shape they stand
 * at the same places. In changed ones the parts that stayed are laid beside each other, and every place is one vote.
 */
export function sameVariables(a, b, { pairs }) {
  const votes = new Map(); // Variable of b -> Map variable of a -> places
  const all = new Map(); // Variable of a -> places
  const vote = (x, y) => {
    if (!x.variable || !y.variable) return;
    if (!votes.has(y.variable)) votes.set(y.variable, new Map());
    const mine = votes.get(y.variable);
    mine.set(x.variable, (mine.get(x.variable) ?? 0) + 1);
    all.set(x.variable, (all.get(x.variable) ?? 0) + 1);
  };
  const general = (w) => (w.variable ? 'variable' : w.shape === 'constant' ? w.word : w.loose);
  for (const { from, to, isSameShape, other } of pairs) {
    const [p, q] = [a.functions[from], b.functions[to]];
    const isOther = (w) => other.some((x) => x.was === w.variable);
    if (isSameShape) p.words.forEach((w, n) => isOther(w) || vote(w, q.words[n]));
    else for (const [i, j] of align(p.words.map(general), q.words.map(general))) vote(p.words[i], q.words[j]);
  }
  // The name of a function that was paired is known without its places.
  const declared = ({ functions, scopes }, n) => {
    const { id } = functions[n].node;
    return id && scopes.variables.find((v) => v.declared.includes(id));
  };
  const found = new Map();
  const taken = new Set();
  const give = (y, x, sure) => {
    if (found.has(y) || taken.has(x)) return;
    found.set(y, { of: x, sure });
    taken.add(x);
  };
  for (const { from, to } of pairs) {
    const [x, y] = [declared(a, from), declared(b, to)];
    if (x && y) give(y, x, 1);
  }
  const rows = [...votes].flatMap(([y, mine]) => {
    const total = [...mine.values()].reduce((s, n) => s + n, 0);
    return [...mine].map(([x, n]) => ({ y, x, n, sure: n / Math.max(total, all.get(x)) }));
  });
  for (const { y, x, sure } of rows.sort((p, q) => q.n - p.n || q.sure - p.sure)) if (sure >= SURE) give(y, x, sure);
  return found;
}

// `{ size: a }` becomes `{ size }` when a gets the name size.
function shorten(id, name, parents, rewrite) {
  const above = parents.get(id);
  const value = above.type === 'AssignmentPattern' && above.left === id ? above : id;
  const property = parents.get(value);
  if (property.type !== 'Property' || property.value !== value || property.computed || property.shorthand) return;
  if (property.key.name === name) rewrite.set(property, () => rewrite.of(value));
}

const OPEN = 'The script uses eval or with, which can see the names of its variables';
// What other modules ask for by its name.
const isExported = ({ refs, declared, scope }, { parents }) =>
  !scope.above &&
  [...refs, ...declared].some((id) => {
    let node = parents.get(id);
    if (node.type === 'ExportSpecifier') return true;
    if (!declared.includes(id)) return false;
    while (node && !/^(Export|Program|BlockStatement)/.test(node.type)) node = parents.get(node);
    return /^Export/.test(node?.type);
  });

/**
 * The text of `b` with the names of `a`: { text, renamed: [{ from, to, sure }], kept: [names that had no place] }.
 * Nothing else changes, so it does the same. A name that something else in reach has gets a number.
 */
export function carryNames(a, b, variables) {
  const { scopes } = b;
  if (scopes.isOpen) return { text: b.text, renamed: [], kept: [], why: OPEN };
  const wanted = [...variables].filter(([y, { of }]) => y.name !== of.name && !isExported(y, scopes));
  const final = new Map(scopes.variables.map((v) => [v, v.name]));
  for (const [y] of wanted) final.set(y, null);

  const usesOf = scopes.variables.map((v) => [v, [...new Set([...v.refs, ...v.declared])]]);
  const uses = new Map(usesOf);
  const scopeOf = (node) => {
    for (let n = node; n; n = scopes.parents.get(n)) if (scopes.scopes.has(n)) return scopes.scopes.get(n);
    return scopes.program;
  };
  // Scope -> the variables and globals that are used in it or below it.
  const seen = new Map();
  const note = (node, what) => {
    for (let s = scopeOf(node); s; s = s.above) {
      if (!seen.has(s)) seen.set(s, new Set());
      seen.get(s).add(what);
    }
  };
  for (const [v, list] of uses) for (const node of list) note(node, v);
  for (const [node, v] of scopes.of) if (!v) note(node, node.name);
  const called = (what) => (typeof what === 'string' ? what : final.get(what));
  const isFree = (v, name) => {
    // Something else with that name is used where this one lives, so it would be hidden.
    for (const what of seen.get(v.scope) ?? []) if (what !== v && called(what) === name) return false;
    // Something between a use and the declaration has that name, so this one would be hidden.
    for (const node of uses.get(v))
      for (let s = scopeOf(node); s && s !== v.scope.above; s = s.above)
        for (const w of s.names.values()) if (w !== v && final.get(w) === name) return false;
    return true;
  };
  const renamed = [];
  const kept = [];
  const choose = (v, name) => {
    for (let n = 1; n <= VERSIONS; n++) {
      const one = n === 1 ? name : `${name}${n}`;
      if (isFree(v, one)) return one;
    }
    return null;
  };
  for (const [v, { of, sure }] of wanted) {
    const name = choose(v, of.name);
    if (!name) continue;
    final.set(v, name);
    if (name !== v.name) renamed.push({ from: v.name, to: name, sure });
    if (name !== of.name) kept.push(of.name);
  }
  for (const [v] of wanted) if (final.get(v) === null) final.set(v, choose(v, v.name) ?? v.name);

  const rewrite = new Rewrite(b.text, scopes.parents);
  for (const [v, list] of uses) {
    if (final.get(v) === v.name) continue;
    for (const id of list) {
      rewrite.set(id, () => final.get(v));
      shorten(id, final.get(v), scopes.parents, rewrite);
    }
  }
  return { text: rewrite.of(b.ast), renamed, kept };
}
