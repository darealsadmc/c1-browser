// Which variables of a script stand for a function that decodes texts, so that a call of it can become its text. The
// recording says what each function gave (src/decoders.js). Here the text of the script has to agree that every call of
// that name reaches this function, and that nothing but its arguments decides what it gives.
import { arranging } from './machinery.js';
import { isFunction, usedBy, walk } from './scopes.js';

// The number V8 has for a function: where its parameters begin.
const beginOf = (fn, text) =>
  fn.type === 'ArrowFunctionExpression' ? fn.start : text.indexOf('(', fn.id?.end ?? fn.start);
const covers = (node, x) => x.start >= node.start && x.end <= node.end;

// { decoders: Map variable -> { texts, params, seen, isCounting }, notes }. `whereIs`: from src/unpack.js.
// `isCounting`: it uses `arguments`, so leaving one out may not be the same as giving undefined.
export function chooseDecoders(round, whereIs, tables) {
  const { text, scope } = round;
  const byPlace = new Map(tables.map((t) => [`${t.start} ${t.end}`, t]));
  const tableOf = (fn) => isFunction(fn) && byPlace.get(`${whereIs(beginOf(fn, text))} ${whereIs(fn.end)}`);
  const found = new Map();
  for (const v of scope.variables) {
    const fn = isFunction(v.init) ? v.init : round.valueOf(v);
    const table = tableOf(fn);
    if (table) found.set(v, { fn, table });
  }
  const names = new Set([...found.keys()].map((v) => v.name));
  const apart = arranging(scope, names).map((s) => ({ start: whereIs(s.start), end: whereIs(s.end) }));
  const decoders = new Map();
  const notes = [];
  for (const [v, { fn, table }] of found) {
    if (!table.isBusy && usesTexts(fn, round, found)) continue;
    const texts = textsOf(v, fn, table, { scope, tableOf });
    // Texts may only have changed while the list they come from was brought into order.
    const isSteady = table.earlier.every((codes) => codes.some((c) => apart.some((s) => covers(s, c))));
    if (!texts || !isSteady) {
      const why = texts ? 'gave other texts for the same values later on' : 'stands for more than one function';
      notes.push(`${v.name} ${why}, so its texts were left as they are`);
      continue;
    }
    decoders.set(v, {
      texts,
      params: fn.params.filter((p) => p.type !== 'RestElement').length,
      seen: table.texts.size,
      isCounting: [...walk(fn)].some((x) => x.name === 'arguments' && scope.of.get(x) === null),
    });
  }
  return { decoders, notes };
}

// What the function gave, or null if its name can stand for something else. Many decoders put another function into
// their own place when they are first called; that is the same decoder if both give the same.
function textsOf(v, fn, table, { scope, tableOf }) {
  const texts = new Map(table.texts);
  if (fn !== v.init) return texts; // Its only value was given to it later
  for (const id of v.writes) {
    if (!covers(fn, id)) return null;
    const above = scope.parents.get(id);
    const later = above.type === 'AssignmentExpression' && tableOf(above.right);
    for (const [key, text] of later?.texts ?? []) {
      if (texts.has(key) && texts.get(key) !== text) return null;
      texts.set(key, text);
    }
  }
  return texts;
}

// Whether a function needs decoded texts for itself: it calls a decoder with something else than what it was given.
// Such a function is a part of the program that happens to give texts.
function usesTexts(fn, round, found) {
  const { scope } = round;
  return [...walk(fn.body)].some((node) => {
    if (node.type !== 'CallExpression') return false;
    let called = round.named(node.callee);
    called = round.named(called && round.valueOf(called)) ?? called;
    if (!found.has(called)) return false;
    const names = node.arguments.flatMap((a) => [...usedBy(a, scope).variables]);
    return !names.some((v) => fn.start <= v.at.start && v.at.end <= fn.end && v.kind !== 'const');
  });
}
