// The part of an obfuscated script that only exists to decode its texts: the decoders, the list they read, the code
// that first brings that list into order, and everything else that nothing but these uses.
import { VALUE_NAMES } from './constants.js';
import { listOf } from './rewrite.js';
import { below, isFunction, usedBy, walk } from './scopes.js';

// Names of the page or the language that a decoder may use.
const HARMLESS = new Set(
  `Array ArrayBuffer Boolean Buffer Date Error Function JSON Math Number Object RangeError RegExp String Symbol TextDecoder
  TypeError Uint8Array Map Set atob btoa decodeURIComponent encodeURIComponent escape unescape eval global globalThis
  isNaN parseFloat parseInt self undefined window NaN Infinity arguments require`.split(/\s+/),
);

// Those a statement may call when it is taken away. Through the others it could change the page.
const PAGE = new Set(['window', 'self', 'global', 'globalThis', 'eval', 'Function', 'Buffer', 'require', 'arguments']);

// { program: { code, names } that decodes without the rest, rest: the script without what only the decoders use,
//   taken: that part, removed: how many statements it has, reads: what the decoders use that is not always the same }
// `piece(start, end)` gives a part of the text for `rest` and `taken`. `canGo(statement)`: whether it may be taken.
export function machineryOf(scope, text, decoders, { piece = (a, b) => text.slice(a, b), canGo = () => true } = {}) {
  const starts = scope.variables.filter((v) => decoders.has(v.name));
  let code = '';
  const names = new Set();
  const reads = new Set();
  const gone = new Set();
  // Decoders can stand at the beginning of several functions.
  for (const list of new Set(starts.map((v) => listAround(v.at, scope)))) {
    const part = collect(list, starts, scope);
    for (const v of part.variables) names.add(v.name);
    for (const s of part.statements) for (const name of fromOutside(s, scope)) reads.add(name);
    code += part.statements.map((s) => `${text.slice(s.start, s.end)};\n`).join('');
    for (const s of unused(part, scope)) if (canGo(s)) gone.add(s);
  }
  let [rest, taken] = ['', ''];
  let at = 0;
  for (const s of [...gone].sort((a, b) => a.start - b.start)) {
    if (s.start < at) continue;
    rest += `${piece(at, s.start)};`;
    taken += `${piece(s.start, s.end)}\n`;
    at = s.end;
  }
  return {
    program: code ? { code, names } : null,
    reads: [...reads],
    rest: rest + piece(at, text.length),
    taken,
    removed: gone.size,
  };
}

// The statements that bring the list of a decoder into order. What they decode depends on how far they are.
export function arranging(scope, decoders) {
  const starts = scope.variables.filter((v) => decoders.has(v.name));
  return [...new Set(starts.map((v) => listAround(v.at, scope)))].flatMap((list) =>
    collect(list, starts, scope).statements.filter((s) => s.type === 'ExpressionStatement'),
  );
}

function listAround(node, { parents }) {
  let x = node;
  while (!listOf(parents.get(x))?.includes(x)) x = parents.get(x);
  return listOf(parents.get(x));
}
const covers = (node, x) => x.start >= node.start && x.end <= node.end;

function collect(list, starts, scope) {
  const needed = new Set(list);
  const about = new Map(list.map((s) => [s, { ...usedBy(s, scope), makes: new Set(), writes: new Set() }]));
  for (const v of scope.variables) {
    for (const s of list) {
      if (v.declared.some((id) => covers(s, id)) && !isInner(v, s)) about.get(s).makes.add(v);
      if (v.writes.some((id) => covers(s, id)) && !isInner(v, s)) about.get(s).writes.add(v);
    }
  }
  const variables = new Set(starts.filter((v) => list.some((s) => about.get(s).makes.has(v))));
  needed.clear();
  for (let size = -1; size !== needed.size + variables.size;) {
    size = needed.size + variables.size;
    for (const s of list) {
      const { makes, writes, variables: uses, names } = about.get(s);
      const touches = [...makes, ...writes].some((v) => variables.has(v));
      if (!needed.has(s) && !touches && !arranges(s, uses, names, variables)) continue;
      needed.add(s);
      for (const v of [...makes, ...uses]) if (list.some((x) => about.get(x).makes.has(v))) variables.add(v);
    }
  }
  return { statements: list.filter((s) => needed.has(s)), variables, about };
}
// A variable that only exists inside of the statement.
const isInner = (v, s) => covers(s, v.scope.node);
// `(function (list, sum) { ... })(list, 0x1f3a);`
function arranges(s, uses, names, variables) {
  if (s.type !== 'ExpressionStatement') return false;
  let e = s.expression;
  if (e.type === 'UnaryExpression') e = e.argument;
  if (e.type !== 'CallExpression' || !/Function/.test(e.callee.type)) return false;
  return uses.size > 0 && [...uses].every((v) => variables.has(v)) && [...names].every((n) => HARMLESS.has(n));
}

// Whether a statement only calls what the language has, such as `parseInt(x)` and `String.fromCharCode(x)`. Anything
// else that is done with a built-in name could change it: `Math.imul = f`, `String.prototype.x = 1`, `f(window)`.
function onlyCalls(s, { of, parents }) {
  const isCalled = (node, by) => /^(Call|New)Expression$/.test(by.type) && by.callee === node;
  return [...walk(s)].every((id) => {
    if (of.get(id) !== null || VALUE_NAMES.includes(id.name)) return true;
    const above = parents.get(id);
    const isObject = above.type === 'MemberExpression' && above.object === id && isCalled(above, parents.get(above));
    return !PAGE.has(id.name) && (isCalled(id, above) || isObject);
  });
}

// What a statement uses that another page, another computer or another moment gives another value.
function fromOutside(s, { of, parents }) {
  const names = [...walk(s)].filter((id) => of.get(id) === null && !VALUE_NAMES.includes(id.name));
  return names.flatMap((id) => {
    const { name } = id;
    const above = parents.get(id);
    if (name === 'Math') return above.property?.name === 'random' ? ['Math.random'] : [];
    const isSteady = HARMLESS.has(name) && !PAGE.has(name) && name !== 'Date';
    return isSteady || name === 'arguments' ? [] : [name];
  });
}

// Whether a statement does something where it stands. One that only makes functions or plain values does not.
const DOES = /^(Call|New|Assignment|Update|Await|Yield|TaggedTemplate|Import)Expression$/;
function runs(s) {
  if (s.type === 'FunctionDeclaration' || s.type === 'EmptyStatement') return false;
  if (s.type !== 'VariableDeclaration') return true;
  const does = (x) => !isFunction(x) && (DOES.test(x.type) || /^Class|Pattern$/.test(x.type) || below(x).some(does));
  return does(s);
}

// Those statements whose variables nothing else uses.
function unused({ statements, about }, scope) {
  const canGo = (s) => [...about.get(s).names].every((n) => HARMLESS.has(n)) && (!runs(s) || onlyCalls(s, scope));
  const gone = new Set(statements.filter(canGo));
  const isGone = (id) => [...gone].some((s) => covers(s, id));
  const makerOf = new Map(statements.flatMap((s) => [...about.get(s).makes].map((v) => [v, s])));
  // What a statement uses, and what the functions that it uses do.
  const reachedBy = (s) => {
    const reached = new Set(about.get(s).variables);
    for (const v of reached) for (const w of about.get(makerOf.get(v))?.variables ?? []) reached.add(w);
    return [...reached];
  };
  for (let size = -1; size !== gone.size;) {
    size = gone.size;
    for (const s of gone) {
      const { makes, writes } = about.get(s);
      const isUsed = [...makes, ...writes].some((v) => !v.declared.every(isGone) || !v.refs.every(isGone));
      // What stays and is changed here would have another value.
      const isShared = runs(s) && reachedBy(s).some((v) => !v.declared.every(isGone));
      if (isUsed || isShared) gone.delete(s);
    }
  }
  return gone;
}
