// Texts that a program builds letter by letter: `t = []; t.push("a"); t.push("b"); x = t.join("")` and
// `s = ""; s += "a"; s += "b"`. In the code they stand as one text. Only within one block, where every step runs, and
// only if nothing else can see the list or the text half done.
import { change, num, same, walk } from './formula.js';
import { dropUnseen, endsOf, fold, madeOf, swap } from './flow.js';

const str = JSON.stringify;
const isText = (f) => f?.[0] === 'num' && typeof f[1] === 'string' && !f[2];
const isPlain = (s) => !s.kept && !s.flag && !s.wild && s.fn === undefined;
const isJoin = (f, list) => f[0] === 'call' && f[1] === 'join' && same(f[2], list) && f.length <= 4;
const isGiven = (f, list) => f[0] === 'call' && f[1] === 'apply' && f.length === 5 && same(f[4], list);
const count = (f, what) => [...walk(f)].filter((g) => same(g, what)).length;
const formulasIn = (end) => endsOf(end).flatMap((e) => (e.returns ? [e.returns] : []));
const testsIn = (end) => (end.test ? [end.test, ...testsIn(end.yes), ...testsIn(end.no)] : []);

// How often each variable stands in the blocks. That is counted once, and again when the blocks were changed.
class Mentions {
  #blocks;
  #counts = null;
  constructor(blocks) {
    this.#blocks = blocks;
  }
  changed() {
    this.#counts = null;
  }
  of(variable) {
    this.#counts ??= this.#count();
    return this.#counts.get(str(variable)) ?? 0;
  }
  #count() {
    const counts = new Map();
    const add = (f) => {
      for (const g of walk(f)) if (g[0] === 'var') counts.set(str(g), (counts.get(str(g)) ?? 0) + 1);
    };
    for (const { body, end } of this.#blocks) {
      for (const s of body) [s.f, s.to, ...(s.flag ? [s.flag] : [])].forEach(add);
      [...formulasIn(end), ...testsIn(end)].forEach(add);
    }
    return counts;
  }
}

/**
 * Joins such texts in all functions and gives which places are read at the beginning.
 * `evaluated`: the texts that became code in the recording. `pushes`: see src/decompile.js. `shorten`: what is written
 * once and used once is one statement after it.
 */
export function joinLetters(bodies, places, { live, evaluated, pushes, shorten }) {
  const blocks = [...bodies.values()].flat();
  if (blocks.some((b) => b.body.some((s) => s.wild))) return live; // It could use anything
  const mentions = new Mentions(blocks);
  let changed = false;
  for (const b of blocks) {
    const areJoined = [joinLists(b, mentions, pushes), joinSums(b, places)];
    if (!areJoined.includes(true)) continue;
    changed = true;
    mentions.changed();
  }
  const now = changed ? shorten() : live;
  // Last, because nothing in the program reads these. Every other object that nothing looks at goes.
  const all = [...bodies.values()].flat();
  const left = new Mentions(all);
  const texts = new Set(all.flatMap((b) => textsOfCode(b, left, { evaluated, pushes })));
  return dropUnseen(bodies, places, texts, now) && !texts.size ? shorten() : now;
}

// The new lists of a block that only get constants: { made, list, filling, values }
function* constantLists(b, mentions, pushes) {
  for (const made of b.body.filter((s) => lengthMade(s.f) !== null && s.to[0] === 'var')) {
    const list = made.to;
    const own = b.body.slice(b.body.indexOf(made) + 1).filter((s) => count(s.to, list));
    if (!own.length || own.some((s) => !isPlain(s))) continue;
    const values =
      byNumber(own, list, lengthMade(made.f)) ?? (made.f[0] === 'fresh' ? pushed(pushes(own), list) : null);
    if (!values) continue;
    const inOwn = own.reduce((sum, s) => sum + count(s.f, list) + count(s.to, list), 0);
    const others = mentions.of(list) - inOwn - 1;
    yield { made, own, list, others, values };
  }
}
// How long a new list is, `[]` or `new Array(4)`, or null for anything else.
const lengthMade = ([op, about, length, ...more]) => {
  if (op === 'fresh') return about === 'array' ? 0 : null;
  if (op !== 'new' || !same(about, ['global', 'Array']) || more.length) return null;
  return length === undefined ? 0 : length[0] === 'num' && Number.isInteger(length[1]) ? length[1] : null;
};
const isConstant = (f) => f[0] === 'num' && typeof f[1] !== 'symbol';
const pushed = (filling, list) =>
  filling.every((s) => s.push && same(s.push, list) && isConstant(s.f)) ? filling.map((s) => s.f[1]) : null;
// What is in a list of which every entry was written once, by its number: `t[0] = "a"; t[1] = "b"; t.length = 2`. With
// a gap, a second write or another length it is null.
function byNumber(own, list, made) {
  const values = new Map();
  let length = null;
  for (const { to, f } of own) {
    if (to[0] !== 'cell' || !same(to[1], list) || to[2][0] !== 'num' || !isConstant(f)) return null;
    const [, key] = to[2];
    if (key === 'length' && length === null) [, length] = f;
    else if (Number.isInteger(key) && key >= 0 && !values.has(key)) values.set(key, f[1]);
    else return null;
  }
  const isWhole = made <= values.size && (length ?? values.size) === values.size;
  if (!isWhole || [...values.keys()].some((key) => key >= values.size)) return null;
  return Array.from({ length: values.size }, (_, n) => values.get(n));
}
function joinLists(b, mentions, pushes) {
  let changed = false;
  for (const { made, own, list, others, values } of [...constantLists(b, mentions, pushes)]) {
    if (others !== 1) continue;
    const last = b.body.indexOf(own.at(-1));
    const as = (f) =>
      change(f, (g) => {
        if (isJoin(g, list) && (!g[3] || g[3][0] === 'num')) return num(values.join(g[3]?.[1]));
        return isGiven(g, list) && g[2][0] !== 'num' ? given(g, values) : g;
      });
    const from = [made, ...own];
    const at = b.body.findIndex((s, n) => n > last && count(s.f, list));
    if (at >= 0) {
      const s = b.body[at];
      const f = as(s.f);
      if (count(f, list)) continue;
      b.body[at] = { ...s, f: fold(f), pcs: madeOf(...from, s) };
    } else {
      const end = inEnd(b.end, as);
      if ([...formulasIn(end), ...testsIn(end)].some((f) => count(f, list)) || str(end) === str(b.end)) continue;
      b.end = { ...end, pcs: madeOf(...from, b.end) };
    }
    const gone = new Set(from);
    b.body = b.body.filter((s) => !gone.has(s));
    changed = true;
  }
  return changed;
}
// `String.fromCharCode.apply(null, list)`
const given = (g, values) => {
  const [, , callee] = g;
  const name = callee[0] === 'cell' && callee[2][0] === 'num' ? callee[2][1] : null;
  return /^from(CharCode|CodePoint)$/.test(name) ? ['call', name, callee[1], ...values.map((v) => num(v))] : g;
};
const inEnd = (end, as) => {
  if (end.test) return { ...end, test: fold(as(end.test)), yes: inEnd(end.yes, as), no: inEnd(end.no, as) };
  return end.returns ? { ...end, returns: fold(as(end.returns)) } : end;
};

const isSeen = (to, places) => to[0] === 'cell' && !places.isOwn(to);
// `x = y + "a"` and later `x += "b"`, if nothing in between asks for x or changes what it is made of.
function joinSums(b, places) {
  let changed = false;
  for (let n = 0; n < b.body.length; n++) {
    const first = b.body[n];
    if (!isPlain(first) || !(isText(first.f) || (first.f[0] === '+' && isText(first.f[2])))) continue;
    for (let k = n + 1; k < b.body.length; k++) {
      const s = b.body[k];
      if (!isPlain(s)) break;
      if (same(s.to, first.to) && s.f[0] === '+' && same(s.f[1], first.to) && isText(s.f[2])) {
        b.body[k] = { ...s, f: fold(swap(s.f, first.to, first.f)), pcs: madeOf(first, s) };
        b.body.splice(n--, 1);
        changed = true;
        break;
      }
      const isTouched = places.reads(s, first.to) || places.isStale(s.f, first) || places.changes(s.to, first.to, s.f);
      if (isTouched || places.isStale(first.f, s) || places.isStale(first.to, s)) break;
      // An object has its names in the order in which they were written.
      if (isSeen(first.to, places) && isSeen(s.to, places)) break;
    }
  }
  return changed;
}

// A list that the program fills and never reads. If the recording has a text of just these letters that became code,
// that is what the list was for: the interpreter joined it and made a handler out of it. Gives the statements that
// stand for them then.
function textsOfCode(b, mentions, { evaluated, pushes }) {
  const texts = [];
  for (const { made, own, list, others, values } of [...constantLists(b, mentions, pushes)]) {
    const text = values.every((v) => typeof v === 'string') ? values.join('') : null;
    if (others || !evaluated.has(text)) continue;
    const gone = new Set(own);
    const s = { to: list, f: num(text), pc: made.pc, pcs: madeOf(made, ...own) };
    b.body = b.body.filter((o) => !gone.has(o)).map((o) => (o === made ? s : o));
    texts.push(s);
    mentions.changed();
  }
  return texts;
}

/** A statement as lines: `x = "a\nb"` stands in as many as the text has. */
export function inLines(s, { statement, show }) {
  const parts = isText(s.f) && !s.push && !s.flag && s.to[0] !== 'unused' ? s.f[1].match(/[^\n]*\n|[^\n]+$/g) : null;
  if (!parts || parts.length < 2) return [statement(s)];
  const ends = (n) => (n < parts.length - 1 ? ' +' : ';');
  return [`${show(s.to)} =`, ...parts.map((part, n) => `  ${str(part)}${ends(n)}`)];
}
