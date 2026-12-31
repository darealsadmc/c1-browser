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

  const tree = (id) => {
    const after = children.get(id).filter((c) => merges.has(c));
    after.sort((a, b) => at.get(b) - at.get(a));
    const inner = within(id, after);
    return loops.has(id) ? [{ loop: [...inner, { again: id }], label: id }] : inner;
  };
  const within = (id, after) => {
    if (!after.length) {
      const { body, end } = all.get(id);
      return [...body.map((plain) => ({ plain })), ...ending(id, end)];
    }
    const [last, ...rest] = after;
    return [{ block: within(id, rest), label: `to ${last}` }, ...tree(last)];
  };
  const ending = (id, end) => {
    if (end.test) return [{ test: end.test, yes: ending(id, end.yes), no: ending(id, end.no), pcs: end.pcs }];
    if (end.go === undefined) return [leaving(end)];
    if (back(id, end.go)) return [{ again: end.go }];
    return merges.has(end.go) ? [{ leave: `to ${end.go}` }] : tree(end.go);
  };
  return tidy(tree(entry), doing);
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
// Whether nothing after this list ever runs because of it.
function leaves(list) {
  const s = last(list);
  if (!s) return false;
  if (s.returns || s.back || s.stop !== undefined || s.leave !== undefined || s.again !== undefined) return true;
  if (s.test) return leaves(s.yes) && leaves(s.no);
  if (s.block) return leaves(s.block) && !uses(s.block, 'leave', s.label);
  return !!s.loop && !s.while && !s.until && !uses(s.loop, 'leave', s.label);
}
function uses(list, kind, label) {
  return list.some(
    (s) => s[kind] === label || [s.yes, s.no, s.loop, s.block].some((inner) => inner && uses(inner, kind, label)),
  );
}
const not = (f) => (f[0] === '!' ? f[1] : NEGATED[f[0]] ? [NEGATED[f[0]], ...f.slice(1)] : ['!', f]);
// Only comparisons that stay right for NaN and undefined.
const NEGATED = { '===': '!==', '!==': '===', '==': '!=', '!=': '==' };

function tidy(list, doing) {
  let now = list;
  for (let n = 0; n < 50; n++) {
    const before = JSON.stringify(now);
    now = pass(now, null, doing);
    if (JSON.stringify(now) === before) break;
  }
  return now;
}
// `falls`: where the code goes after the end of this list anyway, as { leave } or { again }.
function pass(list, falls, doing) {
  const out = [];
  list.forEach((s, n) => {
    if (out.length && leaves(out)) return;
    const next = n === list.length - 1 ? falls : null;
    if (s.test) {
      const { pcs } = s;
      const yes = pass(s.yes, next, doing);
      const no = pass(s.no, next, doing);
      if (!yes.length && !no.length) {
        const plain = doing(s.test);
        if (plain) out.push({ plain });
      } else if (!yes.length) out.push({ test: not(s.test), yes: no, no: [], pcs });
      else if (no.length && leaves(yes)) out.push({ test: s.test, yes, no: [], pcs }, ...no);
      else if (no.length && leaves(no)) out.push({ test: not(s.test), yes: no, no: [], pcs }, ...yes);
      else out.push({ test: s.test, yes, no, pcs });
    } else if (s.block) {
      const inner = pass(s.block, { leave: s.label }, doing);
      if (uses(inner, 'leave', s.label)) out.push({ block: inner, label: s.label });
      else out.push(...inner);
    } else if (s.loop) {
      out.push(...loop(s, doing));
    } else if (falls && n === list.length - 1 && sameWay(s, falls)) {
      // It goes there anyway.
    } else out.push(s);
  });
  return out;
}
const sameWay = (s, falls) =>
  (s.leave !== undefined && s.leave === falls.leave) || (s.again !== undefined && s.again === falls.again);

function loop(s, doing) {
  let body = pass(s.loop, s.until ? null : { again: s.label }, doing);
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
const endless = (body, n) => !body.some((x, k) => k !== n && ends(x));
const ends = (x) =>
  !!x.returns || !!x.back || x.stop !== undefined || [x.yes, x.no, x.loop, x.block].some((inner) => inner?.some(ends));
