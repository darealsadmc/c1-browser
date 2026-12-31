// A VM that calls a method often looks whether it is there: `f = Math.imul; if (f) x = f.call(Math, x, 31);`. The
// language always has it, so nothing is asked, and once the question is gone the rest becomes `Math.imul(x, 31)`.
import { change, same, walk } from './formula.js';
import { LANGUAGE } from './standard.js';

const str = JSON.stringify;
const isCall = (f) => f[0] === 'call' || f[0] === 'invoke';
const isPlace = (f) => f[0] === 'var' || f[0] === 'cell';
const ends = (end) => (end.test ? [end, ...ends(end.yes), ...ends(end.no)] : []);

// Whether the language has a function of this name in an object of its own, or in every text.
// Node has Error.prepareStackTrace too. In a browser it is only there when a page sets it. The others throw when they
// are read.
const NEVER = new Set(['prepareStackTrace', 'caller', 'arguments']);
const hasMethod = (holder, name) =>
  typeof name === 'string' && !NEVER.has(name) && typeof holder?.[name] === 'function';
const isAlways = ([op, holder, key], isText) => {
  if (op !== 'cell' || key?.[0] !== 'num') return false;
  if (holder[0] === 'global') return LANGUAGE.has(holder[1]) && hasMethod(globalThis[holder[1]], key[1]);
  return isText(holder) && hasMethod(String.prototype, key[1]);
};

/**
 * Takes the questions out of the blocks of one function whose answer is a method that is always there. `isText` says
 * whether a formula is a text for sure. `leave(f, pc)` is told each of them. Gives whether there was one.
 */
export function withoutKnownMethods(blocks, { places, isText, leave }) {
  let found = false;
  for (const b of blocks) {
    // What a place got in this block, or the formula itself.
    const heldAt = (f, before = b.body.length) => {
      if (!isPlace(f)) return f;
      const at = b.body.findLastIndex((s, n) => n < before && isTouched(s, f));
      const s = b.body[at];
      if (!s) return f;
      return str(s.to) === str(f) && !s.flag && s.fn === undefined && !s.wild ? withHolder(s.f, at) : ['unknown'];
    };
    const withHolder = (f, at) => (f[0] === 'cell' ? ['cell', heldAt(f[1], at), f[2]] : f);
    const isTouched = (s, f) =>
      s.wild || s.fn !== undefined || places.changes(s.to, f, s.f) || (!!s.flag && places.changes(s.flag, f));
    const settled = (end) => {
      if (!end.test) return end;
      const f = heldAt(end.test);
      if (!isAlways(f, isText)) return { ...end, yes: settled(end.yes), no: settled(end.no) };
      found = true;
      leave(f, b.pc);
      return settled(end.yes);
    };
    if (ends(b.end).length) b.end = settled(b.end);
  }
  return found;
}

// `Math.imul.call(Math, a, b)` as `Math.imul(a, b)`.
const direct = (g) => {
  const [op, name, callee, self, ...args] = g;
  if (op !== 'call' || name !== 'call' || callee?.[0] !== 'cell' || !self || !same(callee[1], self)) return g;
  const method = callee[2];
  if (method[0] !== 'num' || typeof method[1] !== 'string') return ['invoke', callee, self, ...args];
  const isProduct = method[1] === 'imul' && same(self, ['global', 'Math']) && args.length === 2;
  const isPlain = args.every(([kind]) => kind !== 'spread');
  return isProduct && isPlain ? ['imul', ...args] : ['call', method[1], self, ...args];
};
/** Writes a method that is called with `.call()` on its own object as what it is. Gives whether there was one. */
export function callDirectly(blocks) {
  let found = false;
  for (const b of blocks) {
    if (b.end.returns) {
      const f = change(b.end.returns, direct);
      found ||= !same(f, b.end.returns);
      b.end = { ...b.end, returns: f };
    }
    b.body = b.body.map((s) => {
      const f = change(s.f, direct);
      if (same(f, s.f)) return s;
      found = true;
      // Multiplying does nothing else, unlike a call of which nobody knows what it does. One can stand in there.
      return f[0] === 'imul' && ![...walk(f)].some(isCall) ? { ...s, f, kept: false } : { ...s, f };
    });
  }
  return found;
}
