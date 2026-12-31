// Turns a graph of blocks into nested code. Every reducible graph becomes loops, ifs and labelled blocks without a
// jump
// (N. Ramsey, "Beyond Relooper", 2022); the rest becomes one loop around a switch, which is ugly but never wrong.
//
// A block is { id, body: [statement], end }. `end` is one of
//   { go: id }   { test: formula, yes: end, no: end }   { returns: formula }   { back: true }   { stop: text }
// The result is a list of: { plain: statement }  { test, yes, no }  { loop: list, label, while?, until? }  { block:
// list, label }
// { leave: label }  { again: label }  { returns }  { stop }  { choose: id } with { cases } for the fallback.

const leaving = ({ returns, back, stop, pcs }) => (returns ? { returns, pcs } : back ? { back } : { stop });
const targets = (end) => (end.test ? [...targets(end.yes), ...targets(end.no)] : end.go !== undefined ? [end.go] : []);

// Runs a function that calls itself for each level of nested code, as a generator: `yield` gives it what the call that
// stands there gives. A program can have more levels than fit on the stack.
export function deep(call) {
  const calls = [call];
  let given;
  while (calls.length) {
    const { done, value } = calls.at(-1).next(given);
    if (done) calls.pop();
    else calls.push(value);
    given = done ? value : undefined;
  }
  return given;
}

const NESTED = 100; // Levels from which on a jump is easier to read than one more of them
const MOST_LEVELS = 1000; // More than some 3,000 is code that no engine can read.

// `doing`: gives the statement that keeps what a condition does when both of its ways are the same, or null when it
// only gives a value.
export function structure(blocks, entry, doing = () => null) {
  const all = new Map(blocks.map((b) => [b.id, b]));
  const order = postorder(all, entry).reverse();
  const at = new Map(order.map((id, n) => [id, n]));
  const before = new Map(order.map((id) => [id, []]));
  for (const id of order) for (const t of targets(all.get(id).end)) before.get(t).push(id);
  const dominator = dominators(order, at, before);
  const dominates = (a, b) => {
    for (let x = b; ; x = dominator.get(x)) {
      if (x === a) return true;
      if (x === entry) return false;
    }
  };
  const back = (from, to) => at.get(to) <= at.get(from);
  for (const id of order) {
    for (const t of targets(all.get(id).end)) if (back(id, t) && !dominates(t, id)) return asSwitch(order, all, entry);
  }
  const loops = new Set(order.filter((id) => before.get(id).some((b) => back(b, id))));
  // A block that is reached in several ways is written once, behind a labelled block that those ways leave.
  const merges = new Set(order.filter((id) => before.get(id).filter((b) => !back(b, id)).length > 1));
  const children = new Map(order.map((id) => [id, []]));
  for (const id of order) if (id !== entry) children.get(dominator.get(id)).push(id);

  // Each of these gives a part of the code, and `yield` waits for another one, see deep().
  const tree = function* (id) {
    const after = children.get(id).filter((c) => merges.has(c));
    after.sort((a, b) => at.get(b) - at.get(a));
    const inner = yield within(id, after);
    return loops.has(id) ? [{ loop: [...inner, { again: id }], label: id }] : inner;
  };
  const within = function* (id, after) {
    if (!after.length) {
      const { body, end } = all.get(id);
      return [...body.map((plain) => ({ plain })), ...(yield ending(id, end))];
    }
    const [last, ...rest] = after;
    return [{ block: yield within(id, rest), label: `to ${last}` }, ...(yield tree(last))];
  };
  const ending = function* (id, end) {
    if (end.test)
      return [{ test: end.test, yes: yield ending(id, end.yes), no: yield ending(id, end.no), pcs: end.pcs }];
    if (end.go === undefined) return [leaving(end)];
    if (back(id, end.go)) return [{ again: end.go }];
    return merges.has(end.go) ? [{ leave: `to ${end.go}` }] : yield tree(end.go);
  };
  const code = tidy(deep(tree(entry)), doing);
  return deep(levelsOf(code)) > MOST_LEVELS ? asSwitch(order, all, entry) : code;
}

function postorder(all, entry) {
  const out = [];
  const seen = new Set([entry]);
  const stack = [[entry, targets(all.get(entry).end)]];
  while (stack.length) {
    const top = stack.at(-1);
    const next = top[1].shift();
    if (next === undefined) out.push(stack.pop()[0]);
    else if (!seen.has(next)) {
      seen.add(next);
      stack.push([next, targets(all.get(next).end)]);
    }
  }
  return out;
}

function dominators(order, at, before) {
  const [entry] = order;
  const dominator = new Map([[entry, entry]]);
  const meet = (a, b) => {
    while (a !== b) {
      while (at.get(a) > at.get(b)) a = dominator.get(a);
      while (at.get(b) > at.get(a)) b = dominator.get(b);
    }
    return a;
  };
  for (let changed = true; changed;) {
    changed = false;
    for (const id of order.slice(1)) {
      const best = before
        .get(id)
        .filter((b) => dominator.has(b))
        .reduce(meet);
      if (dominator.get(id) === best) continue;
      dominator.set(id, best);
      changed = true;
    }
  }
  return dominator;
}

function asSwitch(order, all, entry) {
  const ending = (end) => {
    if (end.test) return [{ test: end.test, yes: ending(end.yes), no: ending(end.no), pcs: end.pcs }];
    if (end.go !== undefined) return [{ choose: end.go }];
    return [leaving(end)];
  };
  const cases = order.map((id) => ({
    id,
    list: [...all.get(id).body.map((plain) => ({ plain })), ...ending(all.get(id).end)],
  }));
  return [{ entry, cases }];
}

// ---- Making it read like something a person wrote
// ----------------------------------------------------------------------------------

const last = (list) => list.at(-1);
const inside = (s) => [s.yes, s.no, s.loop, s.block].filter(Boolean);
const levels = new WeakMap(); // Of a list that does not change any more
function* levelsOf(list) {
  if (levels.has(list)) return levels.get(list);
  let most = 0;
  for (const inner of list.flatMap(inside)) most = Math.max(most, yield levelsOf(inner));
  levels.set(list, most + 1);
  return most + 1;
}
// Whether nothing after this list ever runs because of it.
function leaves(list) {
  const all = [list]; // Every one of them has to
  while (all.length) {
    const s = last(all.pop());
    if (!s) return false;
    if (s.returns || s.back || s.stop !== undefined || s.leave !== undefined || s.again !== undefined) continue;
    if (s.test) all.push(s.yes, s.no);
    else if (s.block && !uses(s.block, 'leave', s.label)) all.push(s.block);
    else if (!s.loop || s.while || s.until || uses(s.loop, 'leave', s.label)) return false;
  }
  return true;
}
const uses = (list, kind, label) => someOf(list, (s) => s[kind] === label);
/** Whether something is true of a statement in the list, or in what lies in them. */
export function someOf(list, isIt) {
  const lists = [list];
  while (lists.length) {
    for (const s of lists.pop()) {
      if (isIt(s)) return true;
      lists.push(...inside(s));
    }
  }
  return false;
}
const not = (f) => (f[0] === '!' ? f[1] : NEGATED[f[0]] ? [NEGATED[f[0]], ...f.slice(1)] : ['!', f]);
// Only comparisons that stay right for NaN and undefined.
const NEGATED = { '===': '!==', '!==': '===', '==': '!=', '!=': '==' };

function tidy(list, doing) {
  let now = list;
  for (let n = 0; n < 50; n++) {
    const before = now;
    now = deep(pass(before, null, doing));
    if (isAlike(now, before)) break;
  }
  return now;
}
function isAlike(one, other) {
  const pairs = [[one, other]];
  while (pairs.length) {
    const [a, b] = pairs.pop();
    if (Object.is(a, b)) continue;
    if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
    const keys = Object.keys(a);
    if (keys.length !== Object.keys(b).length) return false;
    for (const key of keys) pairs.push([a[key], b[key]]);
  }
  return true;
}
// `falls`: where the code goes after the end of this list anyway, as { leave } or { again }.
function* pass(list, falls, doing) {
  const out = [];
  for (const [n, s] of list.entries()) {
    if (out.length && leaves(out)) break;
    const next = n === list.length - 1 ? falls : null;
    if (s.test) {
      const { pcs } = s;
      const yes = yield pass(s.yes, next, doing);
      const no = yield pass(s.no, next, doing);
      if (!yes.length && !no.length) {
        const plain = doing(s.test);
        if (plain) out.push({ plain });
      } else if (!yes.length || !no.length) out.push(...(yield oneSided(s, { yes, no, doing })));
      else if (leaves(yes)) out.push({ test: s.test, yes, no: [], pcs }, ...no);
      else if (leaves(no)) out.push({ test: not(s.test), yes: no, no: [], pcs }, ...yes);
      else out.push({ test: s.test, yes, no, pcs });
    } else if (s.block) {
      const inner = yield pass(s.block, { leave: s.label }, doing);
      if (uses(inner, 'leave', s.label)) out.push({ block: inner, label: s.label });
      else out.push(...inner);
    } else if (s.loop) {
      out.push(...(yield loop(s, doing)));
    } else if (falls && n === list.length - 1 && sameWay(s, falls)) {
      // It goes there anyway.
    } else out.push(s);
  }
  return out;
}
// Only one side does something, and behind it all goes on as from the other one. Where that would be too deep the other
// side keeps its jump.
function* oneSided(s, { yes, no, doing }) {
  const [test, other, full] = yes.length ? [s.test, s.no, yes] : [not(s.test), s.yes, no];
  const jump = (yield levelsOf(full)) < NESTED ? [] : yield pass(other, null, doing);
  if (jump.length && leaves(jump)) return [{ test: not(test), yes: jump, no: [], pcs: s.pcs }, ...full];
  return [{ test, yes: full, no: [], pcs: s.pcs }];
}
const sameWay = (s, falls) =>
  (s.leave !== undefined && s.leave === falls.leave) || (s.again !== undefined && s.again === falls.again);

function* loop(s, doing) {
  let body = yield pass(s.loop, s.until ? null : { again: s.label }, doing);
  const after = [];
  // What follows the loop ended up inside of it: `while (true) { if (done) { ...; return } ... }`.
  if (!s.while && !s.until) {
    // `if (more) { ...; continue } done` reads better the other way round.
    const goesOn = body.findIndex((x) => x.test && !x.no.length && last(x.yes)?.again === s.label);
    const rest = body.slice(goesOn + 1);
    if (goesOn >= 0 && rest.length && leaves(rest) && !uses(rest, 'again', s.label)) {
      const { test, yes, pcs } = body[goesOn];
      body = [...body.slice(0, goesOn), { test: not(test), yes: rest, no: [], pcs }, ...yes.slice(0, -1)];
    }
    const n = body.findIndex((x) => x.test && !x.no.length && leaves(x.yes) && !uses(x.yes, 'again', s.label));
    const exits = body.filter((x) => x.test && !x.no.length && leaves(x.yes) && !uses(x.yes, 'again', s.label));
    const plainExit = (x) => x.yes.length === 1 && x.yes[0].leave === s.label;
    if (n >= 0 && !plainExit(body[n]) && !uses(body, 'leave', s.label) && exits.length === 1 && endless(body, n)) {
      after.push(...body[n].yes);
      body = body.with(n, { ...body[n], yes: [{ leave: s.label }], no: [] });
    }
    const [first] = body;
    if (first?.test && plainExit(first))
      return [{ loop: body.slice(1), label: s.label, while: not(first.test), pcs: first.pcs }, ...after];
    const end = last(body);
    if (end?.test && !end.no.length && plainExit(end) && !uses(body, 'again', s.label))
      return [{ loop: body.slice(0, -1), label: s.label, until: not(end.test), pcs: end.pcs }, ...after];
  }
  return [{ ...s, loop: body }, ...after];
}
// Whether the loop only ends at its n-th statement, so that what is there can as well stand behind it.
const endless = (body, n) => !someOf(body.toSpliced(n, 1), (x) => x.returns || x.back || x.stop !== undefined);
