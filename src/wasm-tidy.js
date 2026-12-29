// Makes the statements of wasm-tree.js read like something a person wrote, without changing what they do.
//
// WebAssembly has blocks that are left and loops that are begun again, nothing else. Here they become `if` with
// `else`,
// `while`, `do`, and `switch` whose cases hold their code. What cannot be said that way keeps its label.
//
// New statements: { do: 'repeat', label, body }, a loop that goes on at its end, { do: 'exit', label }, which leaves
// it, and
// { do: 'while' | 'until', test, label, body }, where the question stands in front or behind.
import { expression, GLOBAL, positions } from './wasm-tree.js';

const DEEPEST = 5; // So many `if` inside each other may come from jumps over code

const last = (list) => list.at(-1);
const JUMPS = new Set(['leave', 'again', 'exit', 'return', 'trap']);
const keyOf = (s) =>
  s.do === 'return' ? (s.values.length ? null : 'return') : s.do === 'trap' ? null : `${s.do} ${s.label}`;
const isJump = (s) => !!s && JUMPS.has(s.do);

// The lists of statements inside a statement.
export function inside(s) {
  if (s.do === 'if') return [s.yes, s.no];
  if (s.do === 'switch') return [...s.cases.map((c) => c.body), s.other];
  return s.body ? [s.body] : [];
}
export function* everyStatement(list) {
  for (const s of list) {
    yield s;
    for (const inner of inside(s)) yield* everyStatement(inner);
  }
}
// The expressions that a statement itself is made of.
export function valuesOf(s) {
  if (s.do === 'return') return s.values;
  if (s.args) return s.args;
  return [s.test, s.value].filter(Boolean);
}
const uses = (list, key) => {
  for (const s of everyStatement(list)) if (isJump(s) && keyOf(s) === key) return true;
  return false;
};
// Whether the program can come to the end of a list.
function falls(list) {
  const s = last(list);
  if (!s) return true;
  if (isJump(s)) return false;
  if (s.do === 'if') return falls(s.yes) || falls(s.no);
  if (s.do === 'switch') return falls(s.other) || s.cases.some((c) => falls(c.body));
  if (s.do === 'block') return falls(s.body) || uses(s.body, `leave ${s.label}`);
  if (s.do === 'repeat') return uses(s.body, `exit ${s.label}`);
  return true;
}

const OPPOSITE = {
  eq: 'ne',
  ne: 'eq',
  lt_s: 'ge_s',
  ge_s: 'lt_s',
  gt_s: 'le_s',
  le_s: 'gt_s',
  lt_u: 'ge_u',
  ge_u: 'lt_u',
  gt_u: 'le_u',
  le_u: 'gt_u',
};
const both = (a, b) => expression({ op: 'and also', at: null }, [a, b], 'i32');
const either = (a, b) => expression({ op: 'or else', at: null }, [a, b], 'i32');
export function not(e) {
  if (e.op === 'not') return e.args[0];
  if (e.op === 'and also') return either(...e.args.map(not));
  if (e.op === 'or else') return both(...e.args.map(not));
  const [type, does] = e.op.split('.');
  // For numbers with a point only "equal" has an opposite, because of NaN.
  if (/^i(32|64)$/.test(type) && OPPOSITE[does]) return { ...e, op: `${type}.${OPPOSITE[does]}` };
  if (/^f(32|64)$/.test(type) && /^(eq|ne)$/.test(does)) return { ...e, op: `${type}.${OPPOSITE[does]}` };
  if (e.op === 'i32.eqz') return { ...expression({ op: 'isTrue', at: e.at }, e.args, 'i32') };
  if (e.op === 'isTrue') return { ...expression({ op: 'i32.eqz', at: e.at }, e.args, 'i32') };
  return expression({ op: 'not', at: null }, [e], 'i32');
}

export class Tidier {
  constructor(lifted) {
    this.lifted = lifted;
  }
  drop(list) {
    for (const s of everyStatement(list)) this.lifted.skipped.push(...s.at, ...valuesOf(s).flatMap(positions));
  }
  // `free`: jumps that do the same as coming to the end of this list. `depth`: how many moved `if` are around it.
  clean(list, free, depth = 0) {
    const out = [];
    const queue = [...list];
    while (queue.length) {
      const s = queue.shift();
      const isLast = !queue.length;
      if (isJump(s)) {
        this.drop(queue);
        if (free.has(keyOf(s))) this.lifted.framing.push(...s.at);
        else out.push(s);
        return out;
      }
      if (s.do === 'if') this.question(s, { out, queue, free, depth });
      else if (s.do === 'block') this.block(s, { out, queue, free, depth });
      else if (s.do === 'loop') out.push(...this.loop(s, isLast ? free : new Set()));
      else if (s.do === 'switch') this.choice(s, { out, queue, free });
      else out.push(s);
      if (out.length && !falls(out)) {
        this.drop(queue);
        return out;
      }
    }
    return out;
  }
  question(s, { out, queue, free, depth }) {
    let { test, yes, no } = s;
    const none = new Set();
    // `if (c) { a; go to the end } rest` is `if (c) { a } else { rest }`.
    const skips = (arm) => isJump(last(arm)) && free.has(keyOf(last(arm)));
    if (queue.length && depth < DEEPEST) {
      if (skips(yes) && !no.length) no = queue.splice(0);
      else if (skips(no) && !yes.length) yes = queue.splice(0);
      else if (skips(yes) && falls(no)) no = [...no, ...queue.splice(0)];
      else if (skips(no) && falls(yes)) yes = [...yes, ...queue.splice(0)];
      if (!queue.length) depth++;
    }
    const inner = queue.length ? none : free;
    yes = this.clean(yes, inner, depth);
    no = this.clean(no, inner, depth);
    // An arm that never comes to its end needs no `else` behind it. The shorter one goes first.
    if (yes.length && no.length && !(falls(yes) && falls(no))) {
      const isFirst = !falls(yes) && (falls(no) || yes.length <= no.length);
      const [guard, rest] = isFirst ? [yes, no] : [no, yes];
      if (guard.length === 1) {
        this.push(out, { ...s, test: isFirst ? test : not(test), yes: guard, no: [] });
        out.push(...rest);
        return;
      }
    }
    if (!yes.length && no.length) [test, yes, no] = [not(test), no, yes];
    if (yes.length) return this.push(out, { ...s, test, yes, no });
    if (test.effect || test.traps) out.push({ do: 'run', value: test, at: s.at });
    else this.lifted.framing.push(...s.at, ...positions(test));
  }
  // Two questions in a row with the same answer are one, and so are two inside each other.
  push(out, s) {
    const before = last(out);
    const only = (x) => x?.do === 'if' && !x.no.length;
    if (only(s) && s.yes.length === 1 && only(s.yes[0])) {
      const [inner] = s.yes;
      s = { ...s, test: both(s.test, inner.test), yes: inner.yes, at: [...s.at, ...inner.at] };
    }
    const jump = (x) => (only(x) && x.yes.length === 1 && isJump(x.yes[0]) ? keyOf(x.yes[0]) : null);
    if (jump(s) && jump(before) === jump(s)) {
      const yes = [{ ...before.yes[0], at: [...before.yes[0].at, ...s.yes[0].at] }];
      out[out.length - 1] = { ...before, test: either(before.test, s.test), yes, at: [...before.at, ...s.at] };
    } else out.push(s);
  }
  block(s, { out, queue, free, depth }) {
    const key = `leave ${s.label}`;
    const body = this.clean(s.body, new Set([key, ...(queue.length ? [] : free)]), depth);
    this.lifted.framing.push(...s.at);
    if (uses(body, key)) out.push({ ...s, body, at: [] });
    else queue.unshift(...body);
  }
  // What stands behind belongs to the only case that gets there.
  choice(s, { out, queue, free }) {
    const arms = [...s.cases.map((c) => c.body), s.other];
    const reaching = arms.filter(falls);
    if (queue.length && reaching.length === 1) reaching[0].push(...queue.splice(0));
    const inner = queue.length ? new Set() : free;
    const cases = s.cases.map((c) => ({ ...c, body: this.clean(c.body, inner) }));
    out.push({ ...s, cases, other: this.clean(s.other, inner) });
  }
  loop(s, free) {
    const { label } = s;
    const again = `again ${label}`;
    const exit = { do: 'exit', label, at: [] };
    // A jump to where the loop ends leaves the loop.
    const turned = (list) =>
      list.map((x) => (isJump(x) && free.has(keyOf(x)) ? { ...exit, at: x.at } : within(x, turned)));
    const body = this.clean([...turned(s.body), ...(falls(s.body) ? [exit] : [])], new Set([again]));
    const leaves = (x) => x?.do === 'exit' && x.label === label;
    if (!uses(body, `exit ${label}`) || body.length === 0) return [{ ...s, do: 'repeat', body }];
    if (body.length === 1 && leaves(body[0])) return [];
    const [first] = body;
    if (first.do === 'if' && first.yes.length === 1 && leaves(first.yes[0]) && !first.no.length) {
      return [
        {
          do: 'while',
          label,
          test: not(first.test),
          body: body.slice(1),
          at: [...s.at, ...first.at, ...first.yes[0].at],
        },
      ];
    }
    if (body.length === 1 && first.do === 'if' && first.no.length === 1 && leaves(first.no[0])) {
      return [{ do: 'while', label, test: first.test, body: first.yes, at: [...s.at, ...first.at, ...first.no[0].at] }];
    }
    const end = last(body);
    const isAsked = end.do === 'if' && end.yes.length === 1 && leaves(end.yes[0]) && !end.no.length;
    if (isAsked && !uses(body, again)) {
      const at = [...end.at, ...end.yes[0].at, ...s.at];
      return [{ do: 'until', label, test: not(end.test), body: body.slice(0, -1), at }];
    }
    // The last statement leaves whatever happens: it is no loop, only a place to begin again from.
    return [{ ...s, do: 'repeat', body }];
  }
}
// A statement with its inner lists changed.
function within(s, change) {
  if (s.do === 'if') return { ...s, yes: change(s.yes), no: change(s.no) };
  if (s.do === 'switch')
    return { ...s, cases: s.cases.map((c) => ({ ...c, body: change(c.body) })), other: change(s.other) };
  return s.body ? { ...s, body: change(s.body) } : s;
}

// Whether two expressions are the same calculation.
const isSame = (a, b) =>
  a.op === b.op &&
  a.index === b.index &&
  a.offset === b.offset &&
  a.memory === b.memory &&
  a.table === b.table &&
  a.lane === b.lane &&
  a.args.length === b.args.length &&
  (Object.is(a.value, b.value) || a.value === undefined) &&
  a.args.every((x, n) => isSame(x, b.args[n]));
// `if (c) { do { a } while (c) }` is `while (c) { a }`.
function shortened(s) {
  const [only, ...more] = s.do === 'if' && !s.no.length ? s.yes : [];
  const asked = (e) => (e.op === 'isTrue' ? e.args[0] : e);
  if (only?.do !== 'until' || more.length || !isSame(asked(s.test), asked(only.test))) return s;
  return { ...only, do: 'while', at: [...s.at, ...only.at, ...positions(s.test)] };
}

// ---- Variables that are only needed once

// How often each variable is written and read.
export function countVariables(body) {
  const sets = new Map();
  const reads = new Map();
  const add = (map, v) => map.set(v, (map.get(v) ?? 0) + 1);
  const look = (e) => {
    if (e.op === 'local.get') add(reads, e.index);
    e.args.forEach(look);
  };
  for (const s of everyStatement(body)) {
    if (s.do === 'set') add(sets, s.to);
    if (s.do === 'several') s.to.forEach((v) => add(sets, v));
    valuesOf(s).forEach(look);
  }
  return { sets, reads };
}

const MOST = 30; // Instructions in an expression that is put together here
const LAZY = /^(choose|and also|or else)$/; // Only the first argument is always calculated
const touches = (e) => e.reads.some((v) => v >= GLOBAL);
// Whether two expressions can be calculated in either order. If both can stop the program it may stop with the other
// message, but it stops at the same place.
export const canSwap = (a, b) =>
  !(a.effect && (b.effect || b.traps || b.looks || touches(b))) &&
  !(b.effect && (a.effect || a.traps || a.looks || touches(a)));

// Whether `e` may be calculated where `next` reads the variable, so after everything that `next` calculates before
// that.
function canMove(e, variable, next) {
  const isAlwaysFine = !e.effect && !e.traps;
  // true: the variable is here and `e` can go there, false: it cannot, null: the variable is not in here
  const look = (x) => {
    if (x.op === 'local.get' && x.index === variable) return true;
    for (const [n, a] of x.args.entries()) {
      const found = look(a);
      if (found !== null) return found && (isAlwaysFine || !n || !LAZY.test(x.op));
      if (!canSwap(e, a) && x.reads.includes(variable)) return false;
    }
    return null;
  };
  for (const x of valuesOf(next)) {
    const found = look(x);
    if (found !== null) return found;
    if (!canSwap(e, x)) return false;
  }
  return false;
}
function replaced(e, variable, by) {
  // The place where the variable was read is a place of this expression now.
  if (e.op === 'local.get' && e.index === variable) return { ...by, extra: [...(by.extra ?? []), ...positions(e)] };
  if (!e.reads.includes(variable)) return e;
  const args = e.args.map((a) => replaced(a, variable, by));
  return expression({ ...e, reads: undefined }, args, e.type, { reads: e.op === 'global.get' ? e.reads : [] });
}
export function withValues(s, change) {
  if (s.do === 'return') return { ...s, values: s.values.map(change) };
  if (s.args) return { ...s, args: s.args.map(change) };
  return { ...s, ...(s.test && { test: change(s.test) }), ...(s.value && { value: change(s.value) }) };
}
const isAskedOnce = (s) => !/^(while|until|repeat|block|loop)$/.test(s.do);

// One round. Returns whether something changed.
function fold(list, about) {
  const { sets, reads, lifted } = about;
  let isChanged = false;
  for (let n = 0; n < list.length; n++) {
    const s = list[n];
    for (const inner of inside(s)) isChanged = fold(inner, about) || isChanged;
    // `if (c) v = a; else v = b;`
    if (s.do === 'if' && s.yes.length === 1 && s.no.length === 1) {
      const [[a], [b]] = [s.yes, s.no];
      if (a.do === 'set' && b.do === 'set' && a.to === b.to && a.value.size + b.value.size + s.test.size <= MOST) {
        const value = expression({ op: 'choose', at: null }, [s.test, a.value, b.value], a.value.type);
        list[n] = { do: 'set', to: a.to, value, at: [...s.at, ...a.at, ...b.at] };
        sets.set(a.to, sets.get(a.to) - 1);
        isChanged = true;
        n--;
        continue;
      }
    }
    list[n] = shortened(s);
    if (s.do !== 'set') continue;
    if (!reads.get(s.to)) {
      const { value, at } = s;
      const isNeeded = value.effect || value.traps;
      list.splice(n, 1, ...(isNeeded ? [{ do: 'run', value, at }] : []));
      if (!isNeeded) {
        lifted.framing.push(...at, ...positions(value));
        n--;
      }
      isChanged = true;
      continue;
    }
    const next = list[n + 1];
    if (!next || !isAskedOnce(next) || sets.get(s.to) !== 1 || reads.get(s.to) !== 1 || s.to < lifted.given) continue;
    if (valuesOf(next).reduce((sum, e) => sum + e.size, s.value.size) > MOST) continue;
    if (!canMove(s.value, s.to, next)) continue;
    const by = { ...s.value, extra: [...(s.value.extra ?? []), ...s.at] };
    list.splice(
      n,
      2,
      withValues(next, (e) => replaced(e, s.to, by)),
    );
    reads.set(s.to, 0);
    isChanged = true;
    n = Math.max(-1, n - 2);
  }
  return isChanged;
}

// Changes `lifted` (see wasm-tree.js) and returns it.
export function tidy(lifted) {
  const tidier = new Tidier(lifted);
  lifted.body = tidier.clean(lifted.body, new Set(['return']));
  for (let round = 0; round < 10; round++) {
    if (!fold(lifted.body, { ...countVariables(lifted.body), lifted })) break;
  }
  return lifted;
}
