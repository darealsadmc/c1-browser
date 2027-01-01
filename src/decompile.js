// From the formulas of a VM (src/explain.js) to its program: a listing of its instructions, and code that a person
// can read.
// The code is JavaScript and runs, which is how the tests prove it.
import { fromJson } from './big-int-json.js';
import {
  condition,
  endsOf,
  gatherArguments,
  gatherChoices,
  inOrder,
  interfaces,
  isLonger,
  isNum,
  isYesOrNo,
  join,
  madeOf,
  num,
  Places,
  shorten,
  swap,
  fold,
  wholeOf,
} from './flow.js';
import { change, evaluate, isWhole, same, text, UNKNOWN, walk } from './formula.js';
import { numbersOf } from './algorithm-runs.js';
import { accessorOf } from './accessors.js';
import { algorithmsIn } from './algorithms.js';
import { carryNumbers, reached, runLoops } from './carried-numbers.js';
import { FrameStart } from './frame-start.js';
import { openFrames } from './call-frames.js';
import { EACH_TIME } from './granted.js';
import { Beginning, cellOf, Guests, wayTo } from './guests.js';
import { addressLists, blockOf, functionsOf, instructionsOf } from './instructions.js';
import { inLines, joinLetters } from './letters-together.js';
import { callsAtOnce, NamedFunctions } from './named-functions.js';
import { resultsInPlace, withObjects } from './listing-names.js';
import { NeverRan } from './never-ran.js';
import { openParts } from './open-parts.js';
import { headingOf, interpreterIn } from './program-heading.js';
import { isScopeKey, nameScopes } from './scope-copies.js';
import { callDirectly, withoutKnownMethods } from './known-methods.js';
import { Ref } from './shadow.js';
import { isStandard, RESERVED } from './standard.js';
import { deep, structure } from './structure.js';
import { joined } from './untried-ways.js';

const str = JSON.stringify;
const ERROR = 'error'; // What `catch` calls it

// Blocks with statements and an end, from the ways of an instruction: one, and one more for each side that does
// something of its own.
function asBlocks(b, helper, places) {
  if (b.unexplained) return [unexplainedBlock(b, helper)];
  // A call whose result decides which of these ways it goes comes first, if all of them begin with it. So does one that
  // may throw.
  const asking = (ways, asked) => {
    const done = ways[0].names ?? [];
    const names = [...done, ...Array.from({ length: asked }, helper)];
    // Number of a call -> the variable that says whether it threw. What no call threw has a number below 0: nothing
    // could set a variable for it.
    const flags = new Map();
    for (const [f] of ways.flatMap((w) => w.conditions))
      if (f[0] === 'threw' && f[1] >= 0 && f[1] < names.length && !flags.has(f[1])) flags.set(f[1], helper());
    const named = (f) =>
      change(f, (g) => (g[0] === 'result' ? (names[g[1]] ?? g) : g[0] === 'threw' ? (flags.get(g[1]) ?? g) : g));
    const body = [];
    let kept = (f) => f;
    const keep = ({ saved, save }) => {
      const before = kept;
      kept = (f) => save(before(f));
      body.push(saved); // Later formulas still put something into it
    };
    for (const [n, f] of ways[0].calls.slice(0, asked).entries()) {
      // What is written before the call is the same in all of these ways, see askedOf().
      const early = ways[0].effects.filter((e) => e.since === done.length + n);
      if (early.length) {
        const isMade = (e) => e.to[0] === 'cell' && e.to[1][0] === 'result';
        const all = early.map((e) => ({
          to: insideOf(named(e.to), kept),
          f: kept(named(e.f)),
          isNew: isMade(e),
          isPopped: e.isPopped,
        }));
        const isChanged = (g) =>
          all.some((e) => !e.isNew && places.changes(e.to, g, e.f)) && !speaksOfLater(g, names, done.length + n);
        keep(keeper(isChanged, helper));
        body.push(...inTurn(all, helper, places));
      }
      const call = inItsTurn(named(f), kept);
      const { saved, save } = keeper(cutBy(ways[0], done.length + n, call, { names, places }), helper);
      keep({ saved, save });
      body.push({ to: names[done.length + n], f: call, kept: true, flag: flags.get(done.length + n) });
    }
    const speaks = (f) => kept(named(f));
    const after = ways.map((w) => ({
      ...w,
      names,
      conditions: w.conditions.map(([f, answer]) => [speaks(f), answer]),
      effects: w.effects
        .filter((e) => e.since >= done.length + asked)
        .map((e) => ({ ...e, to: insideOf(named(e.to), kept), f: speaks(e.f) })),
      end: endWith(w.end, speaks),
      calls: w.calls.slice(asked).map((f) => inItsTurn(named(f), kept)),
    }));
    const end = build(after);
    return { ...end, body: [...body.flatMap((s) => (s instanceof Map ? [...s.values()] : [s])), ...(end.body ?? [])] };
  };
  const side = (w) => {
    const done = w.names ?? [];
    const names = [...done, ...w.calls.map(() => helper())];
    const named = (f) => change(f, (g) => (g[0] === 'result' ? (names[g[1]] ?? g) : g));
    const { call, ...rest } = w.end;
    const [asked, effects, calls] = withCalls(w, { done, names, named, rest, helper, places });
    // Where it goes and what it gives was worked out before the effects, so what they change is kept aside.
    const early = [];
    const keep = (f) => {
      if (!effects.some((e) => places.isStale(f, e))) return f;
      // A variable got the same value in its turn, behind what a call in it needs, and holds it until the end.
      const at = effects.findLastIndex((e) => e.to[0] === 'var' && same(e.f, f));
      if (at >= 0 && !effects.some((e, n) => n > at && same(e.to, effects[at].to))) return effects[at].to;
      const known = early.find((s) => same(s.f, f));
      if (known) return known.to;
      early.push({ to: helper(), f });
      return early.at(-1).to;
    };
    const kept = (e) => {
      if (e.test) return { test: [e.test[0], keep(e.test[1]), e.test[2]], yes: kept(e.yes), no: kept(e.no) };
      return e.returns ? { returns: e.isLeft ? e.returns : keep(e.returns) } : e;
    };
    const end = kept(asked);
    const body = [...calls, ...early, ...effects];
    if (call !== undefined) body.push({ to: ['unused'], f: ['run', call], fn: call, kept: true });
    return { ...end, body };
  };
  const build = (ways) => {
    if (!ways.length) return { stop: `never went another way at ${b.pc}` };
    const asked = askedOf(ways);
    if (asked) return asking(ways, asked);
    // The one that asks most is the most special.
    const [first] = [...ways].sort((x, y) => y.conditions.length - x.conditions.length);
    if (!first.conditions.length) return side(first);
    // What asks for a result waits until only ways that make this call are left.
    const [test] = first.conditions.find(([f]) => !asksResult(f)) ?? first.conditions[0];
    const key = str(test);
    // Whoever is 7 is not 9: without this, each of n questions for the same value would double what is written.
    const other = otherValue(test);
    const answers = (f, isYes) => (str(f) === key ? isYes : isYes && other(f) ? false : undefined);
    const branch = (isYes) =>
      build(
        ways
          .filter((w) => w.conditions.every(([f, x]) => (answers(f, isYes) ?? x) === x))
          .map((w) => ({ ...w, conditions: w.conditions.filter(([f]) => answers(f, isYes) === undefined) })),
      );
    const [yes, no] = [branch(true), branch(false)];
    return choice(test, yes, no);
  };
  const end = build(b.ways);
  const blocks = [];
  const block = (id, { body = [], ...rest }) => {
    const at = { id, pc: b.pc, body: body.map((s) => ({ ...s, pc: b.pc, pcs: [b.pc] })) };
    blocks.push(at);
    const split = (e) => {
      if (!e.body?.length) {
        if (e.test) return { test: condition(e.test), yes: split(e.yes), no: split(e.no), pcs: [b.pc] };
        return e.returns ? { ...e, pcs: [b.pc] } : e;
      }
      const side = `${b.id}/${blocks.length}`;
      block(side, e);
      return { go: side };
    };
    at.end = split(rest);
  };
  block(b.id, end);
  return blocks;
}
/**
 * The instructions as they can be written down, and their blocks. `written`: with their operands, see writtenOf().
 * `helper`: gives the name of another variable.
 */
export function blocksOf(written, places, helper) {
  const instructions = written.map((b) => withoutNameless(b, places));
  // Which place the handlers are in is a matter of the interpreter.
  const withoutHandlers = (b) => ({
    ...b,
    ways: b.ways.map((w) => withExactPlaces({ ...w, effects: w.effects.filter((e) => !e.isHandler) }, places.own)),
  });
  return { instructions, blocks: instructions.map(withoutHandlers).flatMap((b) => asBlocks(b, helper, places)) };
}
// Whether a question asks if the same value is another number than the one in `test`.
function otherValue([op, of, is]) {
  if (op !== '===' || typeof is?.[1] !== 'number' || is[0] !== 'num') return () => false;
  const key = str(of);
  return ([op2, of2, is2]) =>
    op2 === op && is2?.[0] === 'num' && typeof is2[1] === 'number' && is2[1] !== is[1] && str(of2) === key;
}
// How many calls have to be made before the next question can be asked: 0 if no way asks for a result, or if they do
// other things until then.
const resultsIn = (f) => [...walk(f)].filter(([op]) => op === 'result' || op === 'threw').map(([, n]) => n);
const asksResult = (f) => resultsIn(f).length > 0;
function askedOf(ways) {
  const done = ways[0].names?.length ?? 0;
  const needs = ways.flatMap((w) => w.conditions.map(([f]) => Math.max(...resultsIn(f)) + 1 - done));
  const asked = Math.min(...needs.filter((n) => n > 0));
  if (asked === Infinity) return 0;
  const early = (w) => w.effects.filter((e) => e.since < done + asked).map(({ to, f, since }) => [to, f, since]);
  const first = (w) => str([w.calls.slice(0, asked), early(w)]);
  const isSame = ways.every((w) => w.calls.length >= asked && first(w) === first(ways[0]));
  return isSame ? asked : 0;
}
// What stands for something inside of the interpreter, such as the result of a call that is not there. It has no name
// in the code of the program, so an instruction that needs it cannot be written down.
const NAMELESS = new Set(['result', 'here', 'at', 'op', 'pc', 'opcode', 'next', 'to', 'given', 'threw']);
// The same for an object that nobody read or wrote. The lift found no name for it and says what it is: `Array:3`.
const isUnknown = ([op, name]) => op === 'object' && name.includes(':') && !/^(function|maker):/.test(name);
const isNameless = (b, places) =>
  !b.unexplained &&
  formulasOf(asBlocks(b, () => ['var', 't'], places)).some((f) =>
    [...walk(f)].some((g) => NAMELESS.has(g[0]) || isUnknown(g)),
  );
function withoutNameless(b, places) {
  if (!isNameless(b, places)) return b;
  const next = b.ways.map((w) => w.end.go).filter((go) => go !== undefined);
  return { ...b, ways: [], unexplained: { opcode: b.opcode, next: [...new Set(next)] } };
}
// The same for the formulas of what a block goes on with.
function endWith(e, make) {
  if (e.test)
    return { test: [e.test[0], make(e.test[1]), e.test[2]], yes: endWith(e.yes, make), no: endWith(e.no, make) };
  return e.returns && !e.isLeft ? { ...e, returns: make(e.returns) } : e;
}
// The parts of a place that is written to: which list, and where in it.
const insideOf = (to, make) => [to[0], ...to.slice(1).map((a) => (Array.isArray(a) ? make(a) : a))];
// Whether a formula speaks of what a call gives that was not made yet: `names` of the results, the first `made` of them
// are there. Nothing that is written before the call can change that, and nobody could keep it.
const speaksOfLater = (f, names, made) => {
  const later = names.slice(made);
  return [...walk(f)].some((g) => g[0] === 'var' && later.some((name) => same(name, g)));
};
// Keeps what formulas speak of and what is about to change: `save` gives a formula with helpers in it, `saved` has what
// they hold.
function keeper(isChanged, helper) {
  const saved = new Map();
  const save = (f) => {
    if ((f[0] === 'var' || f[0] === 'cell') && isChanged(f)) {
      if (!saved.has(str(f))) saved.set(str(f), { to: helper(), f });
      return saved.get(str(f)).to;
    }
    return [f[0], ...f.slice(1).map((a) => (Array.isArray(a) ? save(a) : a))];
  };
  return { saved, save };
}
// What the nth call of a way changes, if it takes the end off a list or moves what lies in one.
function cutBy(way, n, call, { names, places }) {
  if (way.cuts.has(n)) return (g) => places.changes(['cell', call[2], num('length')], g);
  if (!way.moves.has(n)) return () => false;
  const isIn = (g) => wholeOf(call).some((list) => places.isOneList(list, g[1]));
  return (g) => g[0] === 'cell' && !speaksOfLater(g, names, n) && isIn(g);
}
// A read that has its turn among the calls finds what is there by then. Only where it reads was known before.
const inItsTurn = (f, save) => (f[0] === 'cell' ? insideOf(f, save) : save(f));
// The calls of a way with what was written before each of them, and the effects after the last one. All formulas speak
// of what was there when the instruction began, so what an early effect changes is kept for those that come later.
function withCalls(w, { done, names, named, rest, helper, places }) {
  const out = [];
  let end = endWith(rest, named);
  let calls = w.calls.map((f, n) => ({ to: names[done.length + n], f: named(f), kept: f[0] !== 'guest' }));
  let left = w.effects.map((e) => ({
    to: named(e.to),
    f: named(e.f),
    since: Math.min(Math.max(e.since - done.length, 0), calls.length),
    isNew: e.to[0] === 'cell' && e.to[1][0] === 'result',
    isPopped: e.isPopped,
  }));
  for (let n = 0; calls.length; n++) {
    const early = left.filter((e) => e.since === n);
    left = left.filter((e) => e.since !== n);
    const keepAll = ({ saved, save }) => {
      left = left.map((e) => ({ ...e, to: insideOf(e.to, save), f: save(e.f) }));
      calls = calls.map((c) => ({ ...c, f: inItsTurn(c.f, save) }));
      end = endWith(end, save);
      return saved;
    };
    if (early.some((e) => !e.isNew)) {
      const isChanged = (g) =>
        early.some((e) => !e.isNew && places.changes(e.to, g, e.f)) && !speaksOfLater(g, names, done.length + n);
      const saved = keepAll(keeper(isChanged, helper));
      out.push(...saved.values());
    }
    out.push(...inTurn(early, helper, places));
    const call = calls.shift();
    const saved = keepAll(keeper(cutBy(w, done.length + n, call.f, { names, places }), helper));
    out.push(...saved.values(), call);
  }
  return [end, inTurn(left, helper, places), out];
}
// All effects of one moment in an order, see `inOrder`. Each speaks of the lists as they were, and a write behind the
// end makes one longer, a new length can make one shorter. So what is read after such a write was read before all of
// them. Values that are pushed come first, or the push could not be written as one.
function inTurn(effects, helper, places) {
  const plain = inOrder(effects, helper, places);
  // The effects do not know the names that the order needed.
  const named = plain.filter((e) => !effects.some(({ to }) => same(to, e.to)));
  const late = lateReads(plain, places).map((f) => named.reduceRight((g, e) => swap(g, e.to, e.f), f));
  if (!late.length) return plain;
  const first = [];
  const early = (f) => {
    if (!late.some((read) => [...walk(f)].some((g) => same(g, read)))) return f;
    // What looks through a whole list that is written to has to wait, and only what it is asked for does not.
    if (effects.some((e) => places.looksInto({ f, to: [] }, e)) && !late.some((read) => same(f, read)))
      return [f[0], ...f.slice(1).map((a) => (Array.isArray(a) ? early(a) : a))];
    first.push({ to: helper(), f });
    return first.at(-1).to;
  };
  const values = effects.map((e) => (isLonger(e) ? e : { ...e, f: early(e.f) }));
  const pushing = inOrder(values, helper, places);
  if (!lateReads(pushing, places).length) return [...first, ...pushing];
  const kept = late.map((f) => ({ to: helper(), f }));
  const old = (f, isTarget) => kept.reduce((g, k) => swap(g, k.f, k.to, isTarget), f);
  const all = effects.map((e) => ({ ...e, to: old(e.to, true), f: old(e.f) }));
  return [...kept, ...inOrder(all, helper, places)];
}
// What is read after something was written that changes it without naming it: the length of a list that got an entry,
// and the entries of one that was made shorter.
const isBehindEnd = (to, f) => {
  if (to[0] !== 'cell') return false;
  const length = ['cell', to[1], num('length')];
  return [...walk(same(to, length) ? f : to[2])].some((g) => same(g, length));
};
const sizeOf = (f) => [...walk(f)].length;
function lateReads(effects, places) {
  const [late, written] = [new Map(), []];
  for (const { to, f, push, isNew } of pushes(effects)) {
    // A push asks for no length, and another write may, to find its place.
    const asked = [f, ...(to[0] === 'cell' && !push ? to.slice(1) : [])].flatMap((x) => [...walk(x)]);
    const isLate = (g) => written.some((w) => !places.mayBe(w.to, g) && places.changes(w.to, g, w.f));
    for (const g of asked) if (isLate(g)) late.set(str(g), g);
    // What this instruction makes is spoken of as it is when it is filled. Only how long `[...list]` was is not known,
    // so what is put behind its end counts from there.
    if (!isNew || isBehindEnd(to, f)) written.push({ to, f });
  }
  // An entry goes before the length that finds it.
  return [...late.values()].sort((a, b) => sizeOf(b) - sizeOf(a));
}
// An instruction that is not explained stands in the code by its number and address. What it did to registers and
// memory is not known, so nothing before it may be left out. Where it went next is known from the recording.
function unexplainedBlock({ id, pc, unexplained: { opcode, next } }, helper) {
  const to = helper();
  const f = ['call', 'unexplained', num(undefined), num(opcode), num(pc)];
  const goes = (n) => ({ go: n });
  const end = next
    .slice(1)
    .reduce((no, n) => ({ test: ['===', to, num(Number.parseInt(n, 10))], yes: goes(n), no }), goes(next[0]));
  return {
    id,
    pc,
    body: [{ to: next.length > 1 ? to : ['unused'], f, kept: true, wild: true, pc, pcs: [pc] }],
    end: next.length ? end : { stop: 'the recording ends here' },
  };
}
// 1 or 0. A plus sign says so only in front of a yes or no.
const asNumber = (test) => (isYesOrNo(test) ? ['number', test] : ['?', test, num(1), num(0)]);
// `c ? a : b` instead of two sides, when all they do is give one place another value.
function choice(test, yes, no) {
  const [a, b] = [yes.body ?? [], no.body ?? []];
  if (
    yes.go !== undefined &&
    yes.go === no.go &&
    a.length === 1 &&
    b.length === 1 &&
    same(a[0].to, b[0].to) &&
    !a[0].kept &&
    !b[0].kept
  ) {
    const f =
      a[0].f[1] === 1 && b[0].f[1] === 0 && isNum(a[0].f) && isNum(b[0].f)
        ? asNumber(test)
        : ['?', test, a[0].f, b[0].f];
    return { go: yes.go, body: [{ to: a[0].to, f }] };
  }
  return { test, yes, no };
}

// ---- Names and text

const AS = {
  u32: (f) => ['>>>', f, num(0)], i32: (f) => ['|', f, num(0)], u8: (f) => ['&', f, num(255)],
  u16: (f) => ['&', f, num(65535)],
  i8: (f) => ['>>', ['<<', f, num(24)], num(24)], i16: (f) => ['>>', ['<<', f, num(16)], num(16)], f64: (f) => ['number', f],
}; // prettier-ignore
const written = (f) => change(f, (g) => (AS[g[0]] ? AS[g[0]](g[1]) : g));

const formulasOf = (blocks) =>
  blocks.flatMap((b) => {
    const ending = (end) =>
      end.test ? [end.test, ...ending(end.yes), ...ending(end.no)] : end.returns ? [end.returns] : [];
    return [...b.body.flatMap((s) => [s.f, s.to, ...(s.flag ? [s.flag] : [])]), ...ending(b.end)];
  });

// The lists that only the interpreter uses, always at places that are known: its registers, and stacks of a known
// height.
export function ownLists(instructions) {
  const own = new Map();
  const see = (f, asList) => {
    const isRoot = (g) => g[0] === 'var' || g[0] === 'object';
    if (isRoot(f) && !asList) own.set(str(f), false); // The list itself goes somewhere
    if (f[0] === 'cell' && isRoot(f[1])) {
      const key = str(f[1]);
      own.set(key, (own.get(key) ?? true) && isNum(f[2]));
    }
    f.slice(1).forEach((a, n) => Array.isArray(a) && see(a, f[0] === 'cell' && n === 0));
  };
  for (const { ways } of instructions) {
    for (const w of ways) {
      [...w.conditions.map(([f]) => f), ...w.calls, ...(w.end.returns ? [w.end.returns] : [])].forEach((f) => see(f));
      for (const e of w.effects) [e.f, e.to].forEach((f, n) => see(f, n === 1 && f[0] === 'var'));
    }
  }
  return new Set([...own].filter(([, only]) => only).map(([key]) => key));
}

// A question about a formula that is answered once.
function remember(ask) {
  const known = new Map();
  return (f) => {
    const key = str(f);
    if (!known.has(key)) known.set(key, ask(f));
    return known.get(key);
  };
}

// All variables, objects and places that the formulas of a program name, each one once.
export function placesIn(instructions) {
  const all = new Map();
  for (const w of instructions.flatMap(({ ways }) => ways)) {
    const formulas = [...w.conditions.map(([f]) => f), ...w.calls, ...w.effects.flatMap((e) => [e.f, e.to])];
    for (const f of formulas) for (const g of walk(f)) if (/^(var|cell|object)$/.test(g[0])) all.set(str(g), g);
  }
  return [...all.values()];
}
// Number of an object -> the formulas that stood for it when a run began, such as `K` and `box.k`. `R[x]` is no name:
// which one that is can be another each time.
export function namesAtStart(places, tables) {
  const names = new Map();
  for (const f of places.filter((f) => f[0] === 'var' || tables.isSet(f)))
    for (const v of tables.valuesOf(f))
      if (v instanceof Ref) names.set(v.id, (names.get(v.id) ?? new Map()).set(str(f), f));
  return names;
}
// Whether a list can only be reached by its own name. `current = lists[x]` may find each list that was once put into
// another one, so writing to `current` can change it, and `current.k` each one that was seen under that name.
export function othersOf(places, tables, names) {
  const isOpen = places.some(([op, holder]) => op === 'cell' && !tables.isSet(holder));
  const isNamed = ([op, , key]) => op === 'cell' && typeof key[1] === 'string' && !isScopeKey(key[1]);
  const open = new Set(places.filter((f) => isNamed(f) && !tables.isSet(f)).map((f) => f[2][1]));
  const isAlone = (list) => tables.valuesOf(list).every((v) => !(names.get(v?.id)?.size > 1));
  return (list) =>
    tables.isSet(list) && isAlone(list) && !(isOpen && tables.wasListed(list)) && !tables.wasNamed(list, open);
}

// Whether the program can come to a way that nobody recorded while it works this out. That is no error of its own, and
// no `catch` of it may take it for one.
const mayStop = (f, code) =>
  /(?<![.\w$])(stopped|unexplained|missing)\(/.test(code) ||
  [...walk(f)].some(
    ([op, name]) =>
      op === 'invoke' ||
      op === 'guest' ||
      (op === 'new' && name[0] !== 'global') ||
      (op === 'call' &&
        (typeof name !== 'string' || callsAtOnce(name) || /^(apply|call|next|[gs]et \[\])$/.test(name))),
  );

// Names that a variable would hide or that strict code refuses: those the written code calls by itself, such as
// stopped(), and what V8 lists beside the variables of a function.
const NOT_FREE = new Set([
  'arguments',
  ERROR,
  'eval',
  'inherited',
  'missing',
  'run',
  'stopped',
  'undefined',
  'unexplained',
  'vm',
]);
const IS_OBJECT = /^o#?\d+$/; // Named by its number or by where it was met, see src/instructions.js and src/lift.js
// Short names: Map text of a formula -> { name, kind, f }. `kind` is own (r3 is a variable), list, variable,
// or function, one of the script that the code declares.
// `taken` are the names of lists and variables in all functions, `common` the variables that all of them share.
export function namesFor(
  formulas,
  written,
  places,
  program,
  initial,
  fixed,
  { taken, common, variables, functions, registers },
) {
  const names = new Map();
  const mine = new Set(); // Registers are local, so each function may call them r
  const call = (wish, as = taken) => {
    let name = wish;
    for (let n = 2; taken.has(name) || mine.has(name); n++) name = `${wish}${n}`;
    as.add(name);
    return name;
  };
  // A name that the script gave, unless it was made short or looks like one of ours.
  const original = (name) => {
    const given = variables.get(name);
    const isShort = !/^[\w$]{2,}$/.test(given ?? '') || /^([a-z]|mem|code)_?\d*(_\d+)?$/.test(given);
    return isShort || isStandard(given) || RESERVED.has(given) || NOT_FREE.has(given) ? null : given;
  };
  const stacks = new Set(fixed.filter((p) => p[0] === 'cell').map((p) => str(p[1])));
  const cells = formulas.flatMap((f) => [...walk(f)]).filter((g) => g[0] === 'cell');
  const holders = new Map(cells.map((g) => [str(g[1]), g[1]]));
  // A closure that is a register is called like one, `r3`, so no list of registers can be `r`.
  if ([...holders.values()].some((f) => registers.has(f[1]) && places.own.has(str(f)))) mine.add('r');
  // The registers are what the program writes to. A list that it only reads out of gets its name after them.
  const targets = new Set([...written].map((key) => fromJson(key)).flatMap(([op, list]) => (op === 'cell' ? [str(list)] : []))); // prettier-ignore
  const isRead = ([key]) => Number(!targets.has(key));
  for (const [key, f] of [...holders].sort((a, b) => isRead(a) - isRead(b))) {
    if ((f[0] !== 'var' && f[0] !== 'object') || (/^t\d+$/.test(f[1]) && !places.own.has(key))) continue;
    const v = evaluate(f, initial.at({ program }));
    const isProgram = v === program || (v instanceof Ref && program instanceof Ref && v.id === program.id);
    const own = places.own.has(key);
    if (own && registers.has(f[1])) {
      const slots = new Set(cells.flatMap((g) => (str(g[1]) === key ? [str(g[2])] : [])));
      const { number, level } = registers.get(f[1]);
      const name = call(number === undefined ? 'v' : `r${number}${level ? '_outer' : ''}`, mine);
      names.set(key, { name, kind: 'own', f, isOne: slots.size === 1 });
      continue;
    }
    const name = own
      ? call(stacks.has(key) ? 's_' : mine.has('r') ? 'q' : 'r', mine)
      : call(original(f[1]) ?? (isProgram ? 'code' : 'mem'));
    names.set(key, { name, kind: own ? 'own' : 'list', f });
  }
  for (const g of formulas.flatMap((f) => [...walk(f)])) {
    if (names.has(str(g))) continue;
    const called = g[0] === 'object' ? functions.of(g[1], taken) : null;
    if (called) names.set(str(g), { name: called, kind: 'function', f: g });
    // An object that is only handed on, such as `this.scope`, is one that the program takes like any list.
    if (!called && g[0] === 'object' && IS_OBJECT.test(g[1]))
      names.set(str(g), { name: call('mem'), kind: 'list', f: g });
    if (g[0] !== 'var') continue;
    const name = /^t\d+$/.test(g[1]) ? g[1] : (common.get(g[1]) ?? call(original(g[1]) ?? 'v'));
    if (places.shared.has(g[1])) common.set(g[1], name);
    names.set(str(g), { name, kind: 'variable', f: g });
  }
  return names;
}

const nameOf = (fn) => `f${String(fn).replace(/\W/g, '_')}`;

// The variable for one place of a list that only the interpreter has. `q2` and 2 is not `q` and 22.
const ownName = ({ name, isOne }, place) => (isOne ? name : `${name}${/\d$/.test(name) ? '_' : ''}${place}`);

// Text of formulas and statements with the names of namesFor().
export function printer(names) {
  const own = {
    variable: (name) => names.get(str(['var', name]))?.name ?? name,
    object: (name) => names.get(str(['object', name]))?.name ?? name,
    cell: (g) => {
      const h = names.get(str(g[1]));
      return h?.kind === 'own' && isNum(g[2]) ? ownName(h, g[2][1]) : null;
    },
  };
  const show = (f, outer) => text(written(f), own, outer);
  // A statement that begins with `{` would be a block, and `function` would declare one.
  const alone = (code) => (/^(\{|function\b|class\b)/.test(code) ? `(${code})` : code);
  const statement = (s) => {
    if (s.push) return `${show(s.push, 20)}.push(${show(s.f)});`;
    if (s.fn !== undefined) return `${nameOf(s.fn)}();`;
    const accessor = s.to[0] === 'cell' && accessorOf(s.to[2]);
    if (accessor) {
      const { kind, key } = accessor;
      return `Object.defineProperty(${show(s.to[1])}, ${show(key)}, { ${kind}: ${show(s.f)}, enumerable: true, configurable: true });`;
    }
    if (s.to[0] === 'unused' && !s.flag) return `${alone(show(s.f))};`;
    if (s.flag) {
      const does = s.to[0] === 'unused' ? show(s.f) : `${show(s.to)} = ${show(s.f)}`;
      const passes = mayStop(s.f, does) ? `if (${ERROR}?.isStop) throw ${ERROR}; ` : '';
      const keeps = s.to[0] === 'unused' ? '' : ` ${show(s.to)} = ${ERROR};`;
      const head = passes || keeps ? `catch (${ERROR})` : 'catch';
      return `try { ${alone(does)}; ${show(s.flag)} = false; } ${head} { ${passes}${show(s.flag)} = true;${keeps} }`;
    }
    const [op, a, b] = written(s.f);
    const short = /^(\+|-|\*|\/|%|\||\^|&|<<|>>>?)$/.test(op) && same(a, s.to);
    if (short)
      return op === '+' && isNum(b) && b[1] < 0 && !b[2] && isWhole(a)
        ? `${show(s.to)} -= ${-b[1]};`
        : `${show(s.to)} ${op}= ${show(b)};`;
    return `${alone(`${show(s.to)} = ${show(s.f)}`)};`;
  };
  return { show, statement };
}

// `a[a.length] = x; a.length = a.length + 1` is a.push(x).
export function pushes(body) {
  const out = [];
  for (const s of body) {
    const count = isLonger(s) ? s.f[2][1] : 0;
    const last = out.slice(-count);
    if (count && last.length === count && last.every((x, n) => isPushed(x, n, s))) {
      out.length -= count;
      out.push(...last.map((x) => ({ ...x, push: s.to[1], pcs: madeOf(x, s) })));
    } else out.push(s);
  }
  return out;
}
// Whether this is the n-th value that was put behind the end of the list, which gets longer in `s`. The first push
// makes it longer already, so no later value may ask how long it is.
const isPushed = ({ to, f, push }, n, s) =>
  to?.[0] === 'cell' &&
  !push &&
  same(to[1], s.to[1]) &&
  (n ? to[2][0] === '+' && same(to[2][1], s.to) && to[2][2][1] === n : same(to[2], s.to)) &&
  (!n || ![...walk(f)].some((g) => g[0] === 'cell' && same(g[1], s.to[1])));

// `x = a[a.length - 1]; a.length = a.length - 1` is x = a.pop(). For a list with entries both are the same. An empty
// one gives undefined and stays as it is, where the two lines would end the program with an error. Only for lines next
// to each other: what stands between them could read the list by another name. The second line alone is an a.pop() that
// nobody uses the result of. `isSafe(list)`, see popsOf().
export function pops(body, isSafe) {
  const out = [];
  for (const s of body) {
    const last = out.at(-1);
    if (last && isPopped(last, s) && isSafe(s.to[1]))
      out.push({ ...out.pop(), f: ['call', 'pop', s.to[1]], pcs: madeOf(last, s) });
    else if (isShorter(s) && isSafe(s.to[1])) out.push({ ...s, to: ['unused'], f: ['call', 'pop', s.to[1]] });
    else out.push(s);
  }
  return out;
}
const LAZY = /^(\?|&&|\|\||\?\?|pick)$/; // Not all of what these name is worked out
const CALLS = /^(call|invoke|new)$/;
// What a handler puts into a list behind a pop(), see #lengthOf() in src/shadow.js. In a list that is shorter than the
// recorded one `a[a.length - 1]` can be an entry -1, and the script wrote the first one. One value for what was taken
// stays so, and refills() makes it pop() and push(). For any other the place is written as it is for each length.
// A list that only the interpreter reaches holds what the program put there.
function withExactPlaces(w, own) {
  const marked = Map.groupBy(
    w.effects.filter((e) => e.low && e.to[0] === 'cell'),
    (e) => str(e.to[1]),
  );
  const isOneRefill = ([, effects]) => {
    const [, list] = effects[0].to;
    const length = ['cell', list, num('length')];
    const [put, ...more] = effects.filter((e) => !same(e.to, length));
    const count = put?.low;
    const end = effects.find((e) => same(e.to, length));
    return (
      count &&
      !more.length &&
      effects.every((e) => e.since === put.since) &&
      same(put.to[2], ['+', length, num(-count)]) &&
      same(end?.f, count > 1 ? ['+', length, num(1 - count)] : length) &&
      takenFrom(put.f, list, length)?.every((k) => k <= count)
    );
  };
  const isOwn = ([key]) => own.has(key);
  const short = new Set([...marked].filter((one) => isOwn(one) || isOneRefill(one)).map(([key]) => key));
  const effects = [];
  for (const e of w.effects) {
    const [, list] = e.to;
    const key = e.low && e.to[0] === 'cell' ? str(list) : null;
    if (key === null || short.has(key)) {
      if (!e.low || !same(e.to, e.f)) effects.push({ ...e, isPopped: key !== null && !own.has(key) });
      continue;
    }
    const length = ['cell', list, num('length')];
    const exact = (f) => {
      if (isNum(f)) return f;
      const [first, more] = f[0] === '+' && isNum(f[2]) ? [f[1], f[2][1]] : [f, 0]; // How long it was, or is by now
      const place = ['call', 'max', num(undefined), ['+', first, num(-e.low)], num(0)];
      return more + e.low ? ['+', place, num(more + e.low)] : place;
    };
    const isLength = same(e.to, length);
    const isOnlyShorter = isLength && marked.get(key).length === 1;
    if (isOnlyShorter) effects.push({ ...e, isPopped: e.low > 1 });
    else effects.push(isLength ? { ...e, f: exact(e.f) } : { ...e, to: ['cell', list, exact(e.to[2])] });
  }
  const plain = (f) => change(f, (g) => (isLengthBehind(g) && own.has(str(g[3][1][1])) ? g[3] : g));
  return own.size ? changed({ ...w, effects }, plain) : { ...w, effects };
}
// `Math.max(a.length - 1, 0)`: how long a list is behind a pop().
const isLengthBehind = ([op, name, , less, least, ...more]) =>
  op === 'call' &&
  name === 'max' &&
  !more.length &&
  less[0] === '+' &&
  isNum(less[2]) &&
  less[1][0] === 'cell' &&
  same(less[1][2], num('length')) &&
  same(least, num(0));
const changed = (w, make) => ({
  ...w,
  effects: w.effects.map((e) => ({ ...e, to: insideOf(e.to, make), f: make(e.f) })),
  calls: w.calls.map(make),
  conditions: w.conditions.map(([f, ...more]) => [make(f), ...more]),
  end: endWith(w.end, make),
});
// `a.length -= 2` throws for a list with one entry. Each pop() for itself leaves an empty one as it is.
function shorter(s, list, length) {
  const less = same(s.f[1], length) && isNum(s.f[2]) ? -s.f[2][1] : 0;
  const pop = { ...s, to: ['unused'], f: ['call', 'pop', list], isPopped: false };
  return less > 0 ? Array(less).fill(pop) : [s];
}
// `a[a.length - 1] = x` that came from a pop() is a.pop() and a.push(x). The same for more of them,
// `const b = a.pop(); a.push(a.pop() - b)`. `helper` gives a new variable.
// `keeps(list)` is called for one that has other lines between by now: what stands there is right only if the list has
// as many entries as it had in the recording.
export function refills(body, helper, keeps) {
  const out = [];
  for (let n = 0; n < body.length; n++) {
    const s = body[n];
    const [, list, at] = s.isPopped && !s.flag && s.to[0] === 'cell' ? s.to : []; // Or a variable by now
    const length = ['cell', list, num('length')];
    const isFromEnd = same(at, length) || (at?.[0] === '+' && same(at[1], length)); // Or its number is known
    const count = isFromEnd && at[0] === '+' && isNum(at[2]) ? -at[2][1] : 0;
    const cut = body[n + 1];
    const isCut = count === 1 || (!cut?.flag && same(cut?.to, length) && same(cut.f, ['+', length, num(1 - count)]));
    if (list && same(at, num('length'))) {
      out.push(...shorter(s, list, length));
      continue;
    }
    const taken = count > 0 && isCut ? takenFrom(s.f, list, length) : null;
    if (!taken?.every((k) => k <= count)) {
      if (isFromEnd && count) keeps(list);
      out.push(s);
      continue;
    }
    if (count > 1) n++;
    const pcs = [...new Set([...(s.pcs ?? []), ...(count > 1 ? (cut.pcs ?? []) : [])])];
    const put = (to, f) => out.push({ ...s, to, f, isPopped: false, pcs });
    const pop = ['call', 'pop', list];
    const values = new Map(); // How far from the end -> what stands for that entry
    const isInTurn = taken.length === count && taken.every((k, m) => k === m + 1) && !isBehindCall(s.f, list);
    for (let k = 1; k <= count; k++) {
      const isLast = k === count && taken.filter((m) => m === k).length === 1 && !isBehindCall(s.f, list);
      if (isInTurn || isLast) values.set(k, pop);
      else {
        const to = taken.includes(k) ? helper() : ['unused'];
        values.set(k, to);
        put(to, pop);
      }
    }
    put(
      ['cell', list, length],
      change(s.f, (g) => (isEntry(g, list) && g[2][0] === '+' ? values.get(-g[2][2][1]) : g)),
    );
    put(length, ['+', length, num(1)]);
  }
  return out;
}
const isEntry = (g, list) => Array.isArray(g) && g[0] === 'cell' && same(g[1], list);
// Whether a call could run before an entry is read, unless the entry is what it gets.
const isBehindCall = (f, list) =>
  [...walk(f)].filter(([op]) => CALLS.test(op)).length > (CALLS.test(f[0]) && f.some((g) => isEntry(g, list)) ? 1 : 0);
// How far from the end of the list each entry lies that a formula reads, in the order in which it reads them. Null if
// it does something else with the list, or does not read an entry each time.
function takenFrom(f, list, length) {
  if (same(f, list)) return null;
  if (isEntry(f, list)) return f[2][0] === '+' && same(f[2][1], length) && isNum(f[2][2]) ? [-f[2][2][1]] : null;
  if (LAZY.test(f[0]) && [...walk(f)].some((g) => same(g, list))) return null;
  const parts = f.slice(1).map((g) => (Array.isArray(g) ? takenFrom(g, list, length) : []));
  return parts.includes(null) ? null : parts.flat();
}
// Which lists pop() may be written for. `a[a.length - 2] = x` does something else than the script when the list is too
// short, and nobody recorded that. There the program has to end with the error, and not go on with a wrong value. If it
// asks how long the list is, that was recorded. The same if it calculates with `a.length - 1`, which is -1 there.
export function popsOf(blocks) {
  const isLength = (f, list) => same(f, ['cell', list, num('length')]);
  const testsOf = ({ test, yes, no }) => (test ? [test, ...testsOf(yes), ...testsOf(no)] : []);
  // An entry that is found with the length, `a[a.length - 1]`, does not ask for it.
  const asks = (f, list) => isLength(f, list) || (f[0] !== 'cell' && f.slice(1).some((g) => Array.isArray(g) && asks(g, list))); // prettier-ignore
  const tests = blocks.flatMap(({ end }) => testsOf(end));
  const inside = blocks
    .flatMap(({ body }) => body)
    .filter(({ to }) => to?.[0] === 'cell' && to[2][0] === '+' && to[2][2][1] < 0)
    .map(({ to }) => to[1]);
  const isLess = ([op, a, b], list) => op === '+' && isLength(a, list) && b[1] < 0;
  // Also not as an entry: behind both ends of a list is nothing.
  const calculates = (f, list) =>
    Array.isArray(f) &&
    !isLengthBehind(f) &&
    (isLess(f, list) ||
      f.slice(1).some((g, n) => !(n === 1 && f[0] === 'cell' && same(f[1], list)) && calculates(g, list)));
  const statements = blocks.flatMap(({ body }) => body);
  const isUsed = (list) =>
    statements.some(({ to, f }) => !(to && isLength(to, list)) && [to, f].some((g) => calculates(g, list)));
  return (list) => tests.some((f) => asks(f, list)) || !(inside.some((other) => same(other, list)) || isUsed(list));
}
const isShorter = ({ to, f, push, flag }) =>
  !push && !flag && to?.[0] === 'cell' && to[2][1] === 'length' && f[0] === '+' && same(f[1], to) && f[2][1] === -1;
const isPopped = (last, s) =>
  isShorter(s) &&
  !last.push &&
  !last.flag &&
  last.f &&
  same(last.f, ['cell', s.to[1], s.f]) &&
  ![...walk(last.to)].some((g) => same(g, s.to[1]));

// Code of the program from one place on: what a run did, and all others that began there. Functions that the program
// calls by running the interpreter again are only named in it.
/**
 * All instructions with their operands filled in. `made`: what instructionsOf() gives, which gets the instructions that
 * no step reached as well. `about`: see blockOf().
 */
export function writtenOf(made, about, { lifted, explained }) {
  const { found } = made;
  const written = [...found.values()].map((n) => blockOf(n, about));
  // Where no step went, as far as the copy of the program tells.
  const unseen = new NeverRan(lifted, explained, made);
  for (const b of written) {
    for (const { end, way } of b.ways) {
      const isAddress = end.go !== undefined && /^\d+$/.test(end.go) && !found.has(end.go);
      const n = isAddress && !about.functions ? unseen.add(Number(end.go), found.get(b.id), way) : null;
      if (n) written.push(blockOf(n, about));
    }
  }
  // What stands in the code as a number, or not at all. What no instruction ever writes to is the same everywhere.
  const { constants } = explained.operands;
  const built = [...about.fixed, ...made.keys].filter((f) => f[0] !== 'var' || !constants.has(f[1]));
  for (const b of written) {
    for (const w of b.ways) {
      const [from, to] = [found.get(b.id), found.get(w.end.go)];
      if (!to || w.end.call || typeof w.way.ends === 'string') continue;
      const entry = joined(from, w.way, to, built, made.untried);
      if (entry) w.end = { ...w.end, go: entry.id };
      else w.end = { stop: `never went from ${from.pc} to ${to.pc}, where something can be different` };
    }
  }
  return written;
}

function functionOf({ lifted, explained, guests, naming }, guest) {
  const { operands } = explained;
  const made = instructionsOf(lifted, explained, guest.runs, guests);
  const { found, starts, initial, entry, pointers, run, visits, fixed: tables } = made;
  const nodes = [...found.values()];
  const isShared = (list) =>
    starts.some((s) => guests.isShared(evaluate(list, s.initial.at({ program: s.run.memory })), s.run));
  // Other views of the same bytes: what is written to one of them is read through another.
  const besides = remember((list) => {
    const here = starts.map((s) => evaluate(list, s.initial.at({ program: s.run.memory })));
    const others = here.flatMap((v) => (v instanceof Ref && lifted.views?.others(v)) || []);
    return { ids: here.map((v) => v?.id), others: new Set(others.map(({ id }) => id)) };
  });
  const showsSame = (a, b) => besides(a).others.size > 0 && besides(b).ids.some((id) => besides(a).others.has(id));
  // A stack can only be written as variables if its height is the same each time an instruction runs.
  const isSame = (values) => values.size === 1 && !values.has(UNKNOWN);
  const fixed = pointers.filter(
    (p) =>
      nodes.every((n) => isSame(n.pointers.get(p))) && !(p[0] === 'cell' ? isShared(p[1]) : guests.shared.has(p[1])),
  );
  const functions = functionsOf(visits, operands);
  const lists = functions ? addressLists(explained) : new Set();
  const assumed = new Map(); // What it says -> the place and its value, or nothing for a check that was left out
  const leftOut = new Map(); // Check of the interpreter that never failed -> the addresses where it stands
  const rests = new Set(); // Those of them that nothing proves to be the interpreter's
  const leave = (check, pc, isSure) => {
    assumed.set(check);
    if (!isSure) rests.add(check);
    leftOut.set(check, (leftOut.get(check) ?? new Set()).add(pc));
  };
  const outputs = [...run.outputs.values()];
  // A place that holds other things as well can be written over, and then a return goes somewhere else.
  for (const key of functions?.from ?? [])
    if (!lists.has(key)) rests.add(`an address to go back to left alone in ${text(fromJson(key))}`);
  const { byteAt } = made.untried;
  const about = { live: made.live, fixed, operands, functions, lists, tables, leave, outputs, byteAt };
  const written = writtenOf(made, about, { lifted, explained });
  const scopes = nameScopes(
    written,
    tables,
    starts.map((s) => s.initial.cells),
    lifted.steps,
  );
  if (scopes && !scopes.isSure) rests.add('nothing else changes the variables of the closures');
  const own = ownLists(written);
  const named = placesIn(written);
  const objects = namesAtStart(named, tables);
  const isOther = othersOf(named, tables, objects);
  for (const key of own) {
    const list = fromJson(key);
    if (isShared(list) || !isOther(list) || scopes?.isOut(list) || besides(list).others.size) own.delete(key);
  }
  const places = new Places(own, guests.shared, showsSame);
  places.see(written.flatMap((b) => b.ways.flatMap((w) => w.effects)));
  for (const all of objects.values()) if (all.size > 1) places.haveOneList(all.values());
  let helpers = 0;
  const helper = () => ['var', `t${helpers++}`];
  const { instructions, blocks } = blocksOf(written, places, helper);
  const all = new Map(blocks.map((b) => [b.id, b]));
  // Addresses that no step reached.
  const goals = [...all.values()].flatMap((b) => endsOf(b.end).map((e) => e.go));
  const missing = [...new Set(goals)].filter((go) => go !== undefined && !all.has(go));
  for (const id of missing) all.set(id, { id, pc: Number(id), body: [], end: { stop: `never ran: ${id}` } });

  let bodies = new Map([['main', reachable(all, entry)]]);
  for (const blocks of bodies.values()) {
    for (const { fn } of blocks.flatMap((b) => b.body))
      if (fn !== undefined && !bodies.has(fn)) bodies.set(fn, reachable(all, fn));
  }
  // What belongs to one call of a function is variables of it, where that can be shown.
  const isShown = starts.length === 1 && !isTooLarge(bodies);
  const start = isShown && new FrameStart(starts[0], guests, lifted);
  const opened =
    isShown && openFrames(bodies, entry, { start, isShared: (name) => guests.shared.has(name), helper, nameOf });
  const takes = opened ? opened.takes : new Map();
  if (opened) {
    bodies = opened.bodies;
    for (const key of opened.own) own.add(key);
    for (const check of opened.taken) rests.add(check);
    const now = initial.at({ program: run.memory });
    for (const [name, place] of opened.begins) initial.variables.set(name, evaluate(place, now));
  }
  for (const [id, blocks] of bodies) bodies.set(id, join(blocks, id === 'main' ? entry : id));
  let live = shortest(bodies, places, entry, takes);
  const says = programSays({ starts, tables, run, lifted });
  const first = readAhead(starts, places);
  while (carried(bodies, places, entry, says, first)) live = shortest(bodies, places, entry, takes);
  const elsewhere = guest === guests.main ? guests.elsewhere : [];
  const isChanging = changingLists(explained, tables);
  // Constants that the interpreter keeps in a list which its code spells out, and in which it does nothing but look.
  const atStart = (f) => evaluate(f, initial.at({ program: run.memory }));
  let used; // Null if one instruction could do anything
  const saidFor = (f) => {
    const list = start && f[0] === 'cell' && isNum(f[2]) && atStart(f[1]);
    const v = list instanceof Ref && !tables.wasListed(f[1]) ? start.saidIn(list, f[2][1]) : undefined;
    if (v === undefined) return undefined;
    if (used === undefined) used = usedOtherwise(bodies, atStart);
    return !used || used.has(list.id) ? undefined : num(v);
  };
  const known = (f) =>
    globalOf(f, starts, lifted.globals, rests) ??
    (f[0] === 'cell' && isChanging(f[1])
      ? undefined
      : (ofProgram(f, starts) ?? saidFor(f) ?? sameEverywhere(f, starts, elsewhere, { assumed, rests })));
  if (settle(bodies, live, known)) live = shortest(bodies, places, entry, takes);
  if (askNoMethods(bodies, entry, { places, initial, program: run.memory, leave }))
    live = shortest(bodies, places, entry, takes);
  const { evaluated } = lifted;
  const shorten = () => shortest(bodies, places, entry, takes);
  live = joinLetters(bodies, places, { live, evaluated, pushes, shorten });
  for (const [id, blocks] of bodies) {
    if (!runLoops(blocks, places)) continue;
    bodies.set(id, join(reached(blocks, id === 'main' ? entry : id), id === 'main' ? entry : id));
    live = shorten();
  }
  // A list of the interpreter alone holds what the program put there.
  const keeps = (list) => own.has(str(list)) || rests.add(`${text(list)} having entries for each pop()`);
  for (const b of [...bodies.values()].flat()) b.body = refills(b.body, helper, keeps);
  const formulas = [...bodies.values()].flatMap(formulasOf);
  const names = namesFor(formulas, writtenIn(bodies), places, run.memory, initial, fixed, {
    ...naming,
    registers: tables.registers,
  });
  return {
    guest,
    starts,
    initial,
    begins: opened?.begins,
    keys: made.keys,
    addresses: opened?.addresses ?? [],
    names,
    blocks: [...bodies.values()].flat(),
    // Only when all names are settled.
    lines: () => linesOf(bodies, entry, names, takes, guests.shared),
    missing,
    assumed,
    rests,
    leftOut,
    needs: needsOf(sharedFormulas(bodies, takes, guests.shared), names, live, writtenIn(bodies)),
    listing: () => {
      const all = instructions.flatMap((b) => b.ways.flatMap(formulasIn));
      return listing(instructions, found, withObjects(names, all, { initial, program: run.memory }));
    },
    subroutines: bodies.size - 1,
    inner: [], // Functions that can only stand inside this one
  };
}

// The variables of a function that openFrames() made: all that it writes to but its parameters and what other runs of
// the interpreter use as well.
function localsOf(blocks, takes, shared) {
  const written = blocks.flatMap((b) => b.body).flatMap((s) => [s.to, ...(s.flag ? [s.flag] : [])]);
  const names = new Map(written.filter(([op, name]) => op === 'var' && !shared.has(name)).map((f) => [str(f), f]));
  for (const f of takes) names.delete(str(f));
  return [...names.values()];
}
// What the functions of a program use that is not only their own.
function sharedFormulas(bodies, takes, shared) {
  return [...bodies].flatMap(([id, blocks]) => {
    const formulas = formulasOf(blocks);
    if (!takes.has(id)) return formulas;
    const own = new Set([...takes.get(id), ...localsOf(blocks, takes.get(id), shared)].map(str));
    return formulas.map((f) => change(f, (g) => (own.has(str(g)) ? num(0) : g)));
  });
}
const MOST_BLOCKS = 5000;
const isTooLarge = (bodies) => [...bodies.values()].reduce((sum, blocks) => sum + blocks.length, 0) > MOST_BLOCKS;

export function linesOf(bodies, entry, names, opened, shared) {
  const { show, statement } = printer(names);
  const lines = [];
  const about = interfaces(bodies, entry);
  // Only plain variables and lists as a whole: which entries it uses is not settled here.
  const list = (places) => {
    const named = places.filter((f) => names.get(str(f))?.kind !== 'own').map((f) => show(f));
    return [...new Set(named.filter((name) => /^\w+$/.test(name)))].sort(inOrderOfName).join(', ') || 'nothing';
  };
  const isSafe = popsOf([...bodies.values()].flat());
  for (const [id, blocks] of [...bodies].reverse()) {
    const isMain = id === 'main';
    for (const b of blocks) b.body = pops(pushes(b.body), isSafe);
    const tree = structure(blocks, isMain ? entry : id);
    if (opened.has(id)) {
      const args = opened.get(id).map((f) => show(f));
      const locals = localsOf(blocks, opened.get(id), shared).map((f) => show(f));
      lines.push({ text: `  const ${nameOf(id)} = (${args.join(', ')}) => {`, pc: Number.parseInt(id, 10) });
      if (locals.length) lines.push({ text: `    let ${locals.sort(inOrderOfName).join(', ')};` });
    } else if (!isMain) {
      const { takes, gives } = about.get(id);
      const says = [`takes ${list(takes)}`, `gives ${list(gives)}`];
      lines.push({ text: `  const ${nameOf(id)} = () => { // ${says.join('; ')}`, pc: Number.parseInt(id, 10) });
    }
    deep(write(tree, isMain ? 1 : 2, lines, { show, statement, names: labels(tree) }));
    if (isMain) continue;
    if (/^ {4}return( undefined)?;$/.test(lines.at(-1).text)) lines.pop();
    lines.push({ text: '  };' });
  }
  return lines;
}

// `pcs` of a line: the addresses of every instruction it was made of. An instruction whose value stands in several
// lines is in each of them, and one that only jumps, or that nothing uses, is in none.
// { code, lines: [{ text, pc, pcs }], params: [{ name, value }], listing, missing, functions }
export function decompile(lifted, explained, { run: index = 0, others = [] } = {}) {
  const guests = new Guests(lifted, index, others);
  const naming = {
    taken: new Set(),
    common: new Map(),
    variables: lifted.variables,
    functions: new NamedFunctions(lifted.textOf, lifted.makers, (name) =>
      lifted.runs.find((r) => r.things.has(name))?.things.get(name),
    ),
  };
  const about = { lifted, explained, guests, naming };
  const main = functionOf(about, guests.main);
  // Every function that main or another one of them calls.
  const all = new Map([[guests.main, main]]);
  for (const f of all.values()) {
    for (const r of lifted.runs) {
      const guest = guests.of(r);
      if (r.parent && f.guest.runs.includes(lifted.runs[r.parent.run]) && !all.has(guest))
        all.set(guest, functionOf(about, guest));
    }
  }
  const start = startOfMain(main);
  for (const f of all.values()) if (f !== main) f.text = guestText(f, { all, guests, main, start, naming });
  for (const name of naming.common.values()) if (!start.names.has(name)) start.starts.push(name);
  const { params, given, starts } = start;
  const isInterpreter = [...all.values()].some((f) => isDispatcher(f.blocks));
  const takes = [...params, ...given];
  const found = algorithmsIn(
    [...all.values()].map((f) => ({
      name: f.guest.name,
      blocks: f.blocks,
      numbers: () => numbersIn(lifted, f.guest),
      given: constantsGiven(f),
    })),
    main.initial,
  );
  const parts = [...all.values()];
  const same = new Map(parts.flatMap((f) => [...f.assumed]));
  const assumed = [...same.keys(), ...onlyNumbers(lifted)];
  const checks = Map.groupBy(
    parts.flatMap((f) => [...f.leftOut]),
    ([check]) => check,
  );
  const leftOut = [...checks].map(([check, all]) => ({
    text: check,
    pcs: [...new Set(all.flatMap(([, pcs]) => [...pcs]))],
  }));
  // What the program takes for granted because it was the same each time.
  const rests = [...new Set(parts.flatMap((f) => [...f.rests]))].map((check) => check + EACH_TIME);
  const inside = [
    ...declared(starts),
    ...naming.functions.lines(),
    ...main.inner.flatMap((f) => f.text()),
    ...main.lines(),
  ];
  if (hasAssumed(inside)) rests.push('a value marked as assumed was the same each time');
  if (lifted.isOwnPicked) rests.push('where the program picked the interpreter itself out of several, it always does');
  if (lifted.rewrittenBy?.length)
    rests.push(`the program says what it said in the recording, and ${lifted.rewrittenBy.join(', ')} can change it`);
  if (lifted.unfollowed?.length)
    rests.push(
      `the handlers stand where they stood in the recording, and ${lifted.unfollowed.join(', ')} can move them`,
    );
  const heading = headingOf(takes, assumptions(leftOut.length, inside, [...same.values()].filter(Boolean)));
  const lines = [...heading, ...interpreterIn(inside, lifted.lacks), ...inside, { text: '}' }];
  const listed = joinedListing(parts.map((f) => f.listing()));
  const ran = new Set(listed.filter((r) => r.count).map((r) => r.pc));
  const code = marked(lines, found, new Set(listed.map((r) => r.pc).filter((pc) => !ran.has(pc))));
  return {
    code: code.map((l) => l.text).join('\n'),
    lines: code,
    isInterpreter,
    algorithms: found,
    params: takes,
    initial: main.initial,
    keys: main.keys, // Variables that were taken for keys of the program and left out
    addresses: main.addresses, // Places with which only the interpreter finds its memory: { name } or { list, k }
    names: new Map([...parts].reverse().flatMap((f) => [...f.names])),
    listing: listed,
    missing: [...new Set(parts.flatMap((f) => f.missing))],
    assumed,
    rests,
    leftOut,
    functions: parts.reduce((sum, f) => sum + f.subroutines, parts.length - 1),
  };
}
// The code joins texts with + as the script would, but whoever reads it has to know that this was never recorded.
const onlyNumbers = ({ onlyAdded = [] }) =>
  onlyAdded.length ? [`+ was only seen with numbers, in opcode ${onlyAdded.join(', ')}: with a text it joins`] : [];
const MOST_NAMED = 10; // Places in one line
// What a page wrote can hold what ends a line for JavaScript.
const inComment = (s) => (s.length > 60 ? `${s.slice(0, 60)}...` : s).replace(/[\n\r\u2028\u2029]/g, ' ');
const hasAssumed = (lines) => lines.some((l) => l.text.includes('/* assumed */'));
// What the code takes for granted, at its top. The summary of the vm command names each check.
// `same`: the places that hold such a value. The mark goes when one is calculated with, so they are named here.
function assumptions(checks, lines, same) {
  const isMarked = same.length > 0 || hasAssumed(lines);
  const more = same.length > MOST_NAMED ? ` and ${same.length - MOST_NAMED} more` : '';
  const named = same.length ? `: ${same.slice(0, MOST_NAMED).map(inComment).join(', ')}${more}` : '';
  const assumed = `assumed: it was the same each time this ran, but nothing proves that it is a constant${named}`;
  const left = `left out: ${checks} check${checks > 1 ? 's' : ''} of the interpreter that never went another way`;
  // `about` tells a view that this line stands for the list `leftOut`.
  return [isMarked && { text: `  // ${assumed}` }, checks && { text: `  // ${left}`, about: 'leftOut' }].filter(
    Boolean,
  );
}
const inOrderOfName = (a, b) => a.localeCompare(b, 'en', { numeric: true });
// `uses`: name -> the names that have to be there before it, as in `m2 = { stack: m3 }`.
function declared(starts, uses = new Map()) {
  if (!starts.length) return [];
  const left = new Map([...starts].sort(inOrderOfName).map((text) => [/^[^ ]+/.exec(text)[0], text]));
  const order = [];
  const put = (name) => {
    const text = left.get(name);
    if (!left.delete(name)) return;
    for (const one of uses.get(name) ?? []) put(one);
    order.push(text);
  };
  for (const name of [...left.keys()]) put(name);
  return [{ text: `  let ${order.join(', ')};` }];
}

// Code of a function that runs the interpreter again, as lines. It stands in main, or in the function that made it if
// it uses something of that one.
function guestText(f, { all, guests, main, start, naming }) {
  let home = main;
  // What the functions around it call an object.
  const around = (known) => {
    const nameIn = (g, runOf) => {
      const inside = known.map(({ run, v }) => ({ v, from: g.starts.find((s) => s.run === runOf(run)) }));
      if (!inside.every(({ from }) => from)) return null;
      const holds = ({ f: h, name, kind }) =>
        (kind === 'list' || guests.shared.has(h[1])) &&
        inside.every(({ v, from }) => evaluate(h, from.initial.at({ program: from.run.memory })) === v) &&
        name;
      return [...g.names.values()].map(holds).find(Boolean) ?? null;
    };
    // It lies in something that has a name there: `mem.defs[1]`.
    const wayIn = (g, runOf) => {
      if (known.some(({ run, v }) => v.id > run.newest)) return null; // Made by the call
      const lists = [...g.names.values()].filter(({ kind }) => kind === 'list');
      const ways = known.map(({ run, v }) => {
        const from = g.starts.find((s) => s.run === runOf(run));
        if (!from) return null;
        const { cells, often } = guests.memoryAt(run, from);
        const at = from.initial.at({ program: from.run.memory });
        const roots = lists.map(({ name, f: h }) => [name, evaluate(h, at)?.id]).filter(([, id]) => id !== undefined);
        const way = wayTo(v.id, roots, cells);
        return way && { ...way, isOften: often.has(way.last) };
      });
      if (!ways.every((way) => way && way.text === ways[0].text)) return null;
      if (ways.some(({ isOften }) => isOften))
        f.rests.add(`${f.guest.name} finding in ${ways[0].text} what it was made with`);
      return ways[0].text;
    };
    const inMain = nameIn(main, (run) => guests.above(run, main.guest));
    if (inMain) return inMain;
    const makers = new Set(known.map(({ run }) => guests.makerOf(run)).map((run) => run && guests.of(run)));
    const [maker] = makers;
    const isInside = makers.size === 1 && maker !== f.guest && all.has(maker);
    const name = isInside ? nameIn(all.get(maker), (run) => guests.makerOf(run)) : null;
    if (name) home = all.get(maker);
    if (name) return name;
    const way = wayIn(main, (run) => guests.above(run, main.guest));
    if (way) return way;
    const inside = isInside ? wayIn(all.get(maker), (run) => guests.makerOf(run)) : null;
    if (inside) home = all.get(maker);
    if (inside || known.some(({ v }) => v !== known[0].v)) return inside;
    // The same object each time, which only this function uses.
    const { v } = known[0];
    if (known.length < 2 && !guests.isOfInterpreter(known[0].run, known[0].cell)) return null;
    const extra = start.params.find((p) => p.value === v) ?? { name: `mem_${v.id}`, value: v };
    if (!start.params.includes(extra)) start.params.push(extra);
    naming.taken.add(extra.name);
    return extra.name;
  };
  const lists = f.needs.filter(({ kind, live }) => kind === 'list' && live);
  const beginning = new Beginning(f.starts, guests, around, lists);
  const uses = new Map(); // Name -> the names that stand in what it begins with
  const starts = [];
  const unclear = [];
  for (const { name, f: place, kind, live } of f.needs) {
    if (place[0] === 'var' && guests.shared.has(place[1])) continue;
    if (!live) {
      starts.push(name);
      continue;
    }
    const at = place[0] === 'cell' && isNum(place[2]) ? place[2][1] : undefined;
    let values = beginning.valuesOf(place);
    // Only code that never ran reads it.
    if (values.every((v) => v === UNKNOWN)) {
      const held = f.starts.map((one) => heldAtStart(place, one));
      values = held.map((one) => (one ? one.v : UNKNOWN));
      if (held.some((one) => !one)) f.rests.add(`${name} of ${f.guest.name} ${NEVER_READ} being undefined`);
    }
    const from = beginning.found(values, name, { at, cells: beginning.cellsOf(place) });
    if (from === null) unclear.push(name);
    else if (beginning.uses.size) uses.set(name, [...beginning.uses]);
    // The same list has the same name everywhere.
    if (kind === 'list' && naming.taken.has(from)) f.names.get(str(place)).name = from;
    else if (from !== name) starts.push(from === 'undefined' || from === null ? name : `${name} = ${from}`);
  }
  if (f.guest.runs.some((r) => !Object.is(r.gave, r.got))) unclear.push('the result');
  const { taken, guessed } = beginning;
  for (const name of guessed) f.rests.add(`${name} of ${f.guest.name} being what it was called with`);
  const count = Math.max(0, ...taken.keys());
  const args = Array.from({ length: count }, (_, k) => taken.get(k + 1) ?? `_${k + 1}`);
  home.inner.push(f);
  return () => [
    { text: `  const ${f.guest.name} = function (${args.join(', ')}) {`, pc: f.guest.runs[0].entry },
    ...[
      ...declared(starts, uses),
      ...unclear.map((name) => ({ text: `  stopped(${str(`not known where this comes from: ${name}`)});` })),
      ...f.inner.flatMap((g) => g.text()),
      ...f.lines(),
    ].map((l) => ({ ...l, text: `  ${l.text}` })),
    { text: '  };' },
  ];
}
// What the recorded runs of one function read and made.
function numbersIn(lifted, guest) {
  const own = new Set(guest.runs.map((r) => lifted.runs.indexOf(r)));
  const addressed = guest.runs.flatMap((r) => [...r.addressed]);
  return numbersOf(
    lifted.steps.filter((s) => own.has(s.run)),
    addressed,
  );
}
// Map of a place -> the number or text that it held whenever a function began: a VM can keep the constants of its
// program in a list that was made before.
function constantsGiven({ needs, starts }) {
  const at = starts.map(({ run, initial }) => initial.at({ program: run.memory }));
  const out = new Map();
  for (const { f } of needs) {
    const [v, ...more] = at.map((x) => evaluate(f, x));
    if (/^(number|string)$/.test(typeof v) && more.every((x) => x === v)) out.set(str(f), v);
  }
  return out;
}
// The names of known algorithms, behind the line where the first of their constants is used.
export function marked(lines, found, unseen) {
  const notes = new Map();
  lines.forEach((l, n) => unseen.has(l.pc) && notes.set(n, ['never ran']));
  for (const { name, sure, pc } of found) {
    const at = Math.max(0, lines.findIndex((l) => pc !== undefined && l.pc === pc)); // prettier-ignore
    notes.set(at, [...(notes.get(at) ?? []), `${name} (${sure})`]);
  }
  return lines.map((l, n) => (notes.has(n) ? { ...l, text: `${l.text} // ${notes.get(n).join('; ')}` } : l));
}
// Whether code is an interpreter itself: it reads a value from a list at a place, compares it with several numbers, and
// the place moves on in several ways.
function isDispatcher(blocks) {
  const statements = blocks.flatMap((b) => b.body);
  const compared = new Map(); // Text of a place -> the numbers it is compared with
  const see = (end) => {
    if (!end.test) return;
    for (const [op, a, b] of walk(end.test)) {
      if (!/^[=!]==?$/.test(op) || !isNum(b)) continue;
      if (!compared.has(str(a))) compared.set(str(a), new Set());
      compared.get(str(a)).add(b[1]);
    }
    [end.yes, end.no].forEach(see);
  };
  for (const b of blocks) see(b.end);
  return [...compared].some(([key, numbers]) => {
    if (numbers.size < 4) return false;
    const read = statements.filter((s) => str(s.to) === key).map((s) => s.f);
    const sources = [...read, fromJson(key)].flatMap((f) => [...walk(f)]).filter((g) => g[0] === 'cell');
    return sources.some((g) => {
      const places = [...walk(g[2])].filter((k) => k[0] === 'var' || k[0] === 'cell');
      return places.some((p) => statements.filter((s) => same(s.to, p)).length >= 3);
    });
  });
}
// The same instruction can belong to two functions.
export function joinedListing(listings) {
  const rows = new Map();
  for (const row of listings.flat()) {
    const known = rows.get(row.id);
    if (!known) rows.set(row.id, row);
    else rows.set(row.id, { ...(known.count < row.count ? row : known), count: known.count + row.count });
  }
  return [...rows.values()].sort((a, b) => a.pc - b.pc || (a.id < b.id ? -1 : 1));
}

// The name of an object of the browser, such as Math, that every run found in this place.
// One that was given to the interpreter can be another one next time.
export function globalOf(f, starts, globals, rests) {
  const values = starts.map(({ run, initial }) => evaluate(f, initial.at({ program: run.memory })));
  const nameOf = (v) => (v instanceof Ref ? globals.get(v.id) : undefined);
  const known = new Set(values.filter((v) => v !== UNKNOWN).map(nameOf));
  const [name] = known;
  if (known.size !== 1 || !isStandard(name)) return undefined;
  // The code of the interpreter names it, where it uses it or when it put it there.
  const isOwn = ({ run, initial }) =>
    (f[0] === 'var' && run.scopes.get(f[1]) === 'global' && f[1].endsWith(`.${name}`)) ||
    run.asNamed.has(cellOf(f, initial.at({ program: run.memory })));
  if (!starts.every(isOwn)) rests.add(`${text(f)} being ${name}`);
  return ['global', name];
}
// An interpreter can keep the constants of its program in a list of their own. An entry of a list that no instruction
// writes to is taken for one if it was the same in every recording. Nothing proves that, so it is marked in the code.
// Everything else, such as the length of a text that was given, stays what it is: where it came from is known.
export function sameEverywhere(f, starts, elsewhere, { assumed, rests }) {
  if (!elsewhere.length || f[0] !== 'cell' || !isNum(f[2]) || typeof f[2][1] !== 'number') return undefined;
  const isList = f[1][0] === 'var' || f[1][0] === 'object' || (f[1][0] === 'cell' && f[1][1][0] === 'object');
  if (!isList) return undefined;
  const values = [...starts, ...elsewhere].map(({ run, initial }) => evaluate(f, initial.at({ program: run.memory })));
  const known = values.filter((v) => v !== UNKNOWN);
  const seenThere = values.slice(starts.length).some((v) => v !== UNKNOWN);
  const [v] = known;
  if (!seenThere || v instanceof Ref || typeof v === 'symbol' || !known.every((x) => Object.is(x, v))) return undefined;
  const [place, value] = [text(f), text(num(v))];
  assumed.set(`${value} is a constant: ${place} was the same in every recording`, `${place} = ${value}`);
  rests.add(`${place} being ${value}`); // The mark in the code goes when it is calculated with
  return Object.assign(num(v), { 2: 'assumed' });
}
// Entries of the program, where its operands are put together from pieces of them.
export function ofProgram(f, starts) {
  const [{ run }] = starts;
  if (f[0] !== 'cell' || !isNum(f[2]) || !(run.memory instanceof Ref)) return undefined;
  const at = starts.map((s) => s.initial.at({ program: s.run.memory }));
  if (!at.every((x) => evaluate(f[1], x) === run.memory)) return undefined;
  const [v, ...others] = at.map((x) => evaluate(f, x));
  return typeof v === 'number' && others.every((x) => x === v) ? num(v) : undefined;
}
// Whether an instruction of the VM can write to a list: registers, stacks and memory.
export function changingLists(explained, tables) {
  const ways = [...explained.opcodes.values()].flatMap((o) => [...o.blocks.values()].flat());
  const targets = new Set(ways.flatMap((w) => w.effects.filter((e) => e.target).map((e) => str(e.target[0]))));
  // Writing to `lists[x]` can change any list that lies in another one.
  const reachesOthers = [...targets].some((key) => !tables.isSet(fromJson(key)));
  return (list) => targets.has(str(list)) || (reachesOthers && tables.wasListed(list));
}
const writtenIn = (bodies) => new Set([...bodies.values()].flat().flatMap((b) => b.body.map((s) => str(s.to))));
// Such a value stands in the code itself, unless its place gets another value later.
export function settle(bodies, live, know) {
  const blocks = [...bodies.values()].flat();
  const written = writtenIn(bodies);
  const names = new Map(); // Text of a place -> the formula for what it always holds
  // In the order in which the code uses them, so that what is assumed is told in that order as well.
  const asked = new Set(written);
  const ask = (f) => {
    const key = str(f);
    if (!live.has(key) || asked.has(key)) return;
    asked.add(key);
    const known = know(f);
    if (known) names.set(key, known);
  };
  for (const f of formulasOf(blocks)) for (const g of walk(f)) ask(g);
  if (!names.size) return false;
  const swap = (f) => fold(change(f, (g) => names.get(str(g)) ?? g));
  const inEnd = (end) => {
    if (end.test) return { ...end, test: swap(end.test), yes: inEnd(end.yes), no: inEnd(end.no) };
    return end.returns ? { ...end, returns: swap(end.returns) } : end;
  };
  for (const b of blocks) {
    b.body = b.body.map((s) => ({ ...s, f: swap(s.f), to: swap(s.to) }));
    b.end = inEnd(b.end);
  }
  return true;
}

// Numbers of the objects that some code does more with than to look into them, under any name: it writes to them,
// deletes from them, gives them another name or hands them to a call, `sort(list)`. `atStart(f)`: what lay there.
export function usedOtherwise(bodies, atStart) {
  if ([...bodies.values()].flat().some((b) => b.body.some((s) => s.wild))) return null;
  const ids = new Set();
  const asked = new Set();
  const use = (f) => {
    if (!/^(var|cell|object)$/.test(f[0]) || asked.has(str(f))) return;
    const v = atStart(f);
    if (asked.add(str(f)) && v instanceof Ref) ids.add(v.id);
  };
  const look = (f) => {
    for (const g of walk(f))
      for (const [n, a] of g.entries()) if (n && Array.isArray(a) && (g[0] !== 'cell' || n > 1)) use(a);
  };
  for (const blocks of bodies.values()) {
    for (const s of blocks.flatMap((b) => b.body)) if (s.to[0] === 'cell') use(s.to[1]);
    for (const f of formulasOf(blocks)) [use(f), look(f)];
  }
  return ids;
}

// What the program says at each place, and the texts that the interpreter holds in variables, such as an alphabet: only
// what nothing ever writes to. For evaluate().
export function programSays({ starts, tables, run, lifted }) {
  const at = starts.map((s) => s.initial.at({ program: s.run.memory }));
  const same = (values) => (values.every((v) => Object.is(v, values[0])) ? values[0] : UNKNOWN);
  const variables = new Map();
  const reads = lifted.steps.flatMap((step) => step.stretches.map((x) => x.reads));
  const isAlways = (name, v) => reads.every((all) => !all.has(name) || all.get(name) === v);
  const variable = (name) => {
    if (!tables.isSet(['var', name])) return UNKNOWN;
    const v = same(at.map((x) => x.variable(name)));
    if (v === run.memory) return v;
    const isText = typeof v === 'string' && starts.every((s) => s.run.asWritten.has(name));
    return isText && isAlways(name, v) ? v : UNKNOWN;
  };
  return {
    variable: (name) => {
      if (!variables.has(name)) variables.set(name, variable(name));
      return variables.get(name);
    },
    object: (name) => (run.things.get(name) === run.memory ? run.memory : UNKNOWN),
    read: (object, key) => {
      if (object !== run.memory || tables.written.has(`${object.id}.${key}`)) return UNKNOWN;
      return same(at.map((x) => x.read(object, key)));
    },
    results: [],
  };
}
// The numbers that the interpreter had read from the program before its first instruction began.
export function readAhead(starts, places) {
  const first = new Map();
  for (const name of starts[0].run.asRead ?? []) {
    const [v, ...others] = starts.map((s) => (s.run.asRead?.has(name) ? s.initial.variables.get(name) : undefined));
    const isOne = typeof v === 'number' && others.every((x) => Object.is(x, v));
    if (isOne && places.isOwn(['var', name])) first.set(str(['var', name]), num(v));
  }
  return first;
}
function carried(bodies, places, entry, says, first) {
  let changed = false;
  for (const [id, blocks] of bodies) {
    const from = id === 'main' ? entry : id;
    if (!carryNumbers(blocks, from, places, says, id === 'main' ? first : undefined)) continue;
    bodies.set(id, join(reached(blocks, from), from));
    changed = true;
  }
  return changed;
}

// `takes`: the parameters of functions that have variables of their own, see src/call-frames.js.
export function shortest(bodies, places, entry, takes) {
  let live = shorten(bodies, places, entry, takes);
  for (let changed = true; changed;) {
    const gathers = (blocks) => [gatherArguments(blocks, places), callDirectly(blocks)].includes(true);
    changed = [...bodies.values()].map(gathers).includes(true);
    for (const [id, blocks] of bodies) {
      const from = id === 'main' ? entry : id;
      if (!gatherChoices(blocks, from)) continue;
      bodies.set(id, join(reachable(new Map(blocks.map((b) => [b.id, b])), from), from));
      changed = true;
    }
    if (changed) live = shorten(bodies, places, entry, takes);
  }
  return live;
}

// The questions whether Math.imul is there, see src/known-methods.js. Gives whether it left any out.
function askNoMethods(bodies, entry, { places, initial, program, leave }) {
  const written = writtenIn(bodies);
  const isText = (f) =>
    (f[0] === 'num' && typeof f[1] === 'string') ||
    f[0] === 'text' ||
    (f[0] === 'var' && !written.has(str(f)) && typeof evaluate(f, initial.at({ program })) === 'string');
  let found = false;
  for (const [id, blocks] of bodies) {
    const tell = (f, pc) => leave(`${text(f)} is there`, pc, true);
    if (!withoutKnownMethods(blocks, { places, isText, leave: tell })) continue;
    const from = id === 'main' ? entry : id;
    bodies.set(id, join(reachable(new Map(blocks.map((b) => [b.id, b])), from), from));
    found = true;
  }
  return found;
}

// Copies of the blocks that can be reached from one of them without calling anything.
export function reachable(all, entry) {
  const out = new Map();
  const todo = [entry];
  while (todo.length) {
    const id = todo.pop();
    if (out.has(id)) continue;
    const b = all.get(id);
    out.set(id, { ...b, body: [...b.body], end: structuredClone(b.end) });
    todo.push(...endsOf(b.end).map((e) => e.go).filter((go) => go !== undefined)); // prettier-ignore
  }
  return [...out.values()];
}

// The places a function finds something in when it begins: [{ name, f, kind, live }]. A variable for a list that the
// program sets each time before it reads it is none of them.
export function needsOf(formulas, names, live, written) {
  const needs = new Map();
  const isLive = (f) => live.has(str(f)) || !written.has(str(f));
  const add = (name, f, kind) => needs.has(name) || needs.set(name, { name, f, kind, live: live.has(str(f)) });
  for (const g of formulas.flatMap((f) => [...walk(f)])) {
    const h = names.get(str(g[0] === 'cell' ? g[1] : g));
    if (g[0] === 'cell' && h?.kind === 'own') add(ownName(h, g[2][1]), g, 'value');
    else if (h?.kind === 'variable') add(h.name, g, 'value');
    else if (h?.kind === 'list' && !needs.has(h.name)) needs.set(h.name, { name: h.name, f: h.f, kind: 'list', live: isLive(h.f) }); // prettier-ignore
  }
  return [...needs.values()];
}
const NEVER_READ = '(only code that never ran reads it)';
// What a place held when the program began, where no instruction read it: { v, isSaid }, or null if nobody knows.
// `isSaid`: the code of the interpreter says so, and it is the same for every input.
function heldAtStart(f, { run, initial }) {
  if (f[0] === 'var') return run.variables?.get(f[1]) ?? null;
  if (f[0] !== 'cell') return null;
  const [list, key] = [f[1], f[2]].map((g) => evaluate(g, initial.at({ program: run.memory })));
  const { entries, isPassed } = (list instanceof Ref && run.lists?.get(list.id)) || {};
  if (!entries || !Number.isInteger(key) || key < 0) return null;
  return key < entries.length ? entries[key] : { v: undefined, isSaid: !isPassed };
}
// What the program finds when it starts: plain values are written down, objects become parameters. `rests` gets the
// places of which nobody knows what they held.
export function startOfMain({ needs, starts: runs, begins, rests }) {
  const params = [];
  const given = [];
  const starts = [];
  const unknown = [];
  for (const { name, f, kind, live } of needs) {
    const values = runs.map(({ run, initial }) => evaluate(f, initial.at({ program: run.memory })));
    const value = values.find((v) => v !== UNKNOWN && v !== undefined) ?? values[0];
    if (kind === 'list' && live) params.push({ name, value });
    else if (!live) starts.push(name);
    else if (value === UNKNOWN) {
      const held = heldAtStart(f, runs[0]);
      if (!held) unknown.push({ name, value, f });
      // A symbol has no text that the code could say.
      else if (!held.isSaid || held.v instanceof Ref || typeof held.v === 'symbol')
        given.push({ name, value: held.v, f });
      else starts.push(held.v === undefined ? name : `${name} = ${text(num(held.v))}`);
    } else if (value instanceof Ref) params.push({ name, value });
    // What it began with came from outside, so it can be another value next time, also where it was nothing.
    else given.push({ name, value, f: begins?.get(f[1]) ?? f });
  }
  given.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
  // They stand behind the others, so that those keep their places.
  given.push(...unknown);
  for (const { name } of unknown) rests.add(`${name} ${NEVER_READ} being given by the caller`);
  return { params, given, starts, names: new Set(needs.map((n) => n.name)) };
}

function labels(tree) {
  const out = new Map();
  const see = function* (list) {
    for (const s of list) {
      if (s.label !== undefined && !out.has(s.label)) out.set(s.label, `L${out.size + 1}`);
      for (const inner of [s.yes, s.no, s.loop, s.block, ...(s.cases ?? []).map((c) => c.list)])
        if (inner) yield see(inner);
    }
  };
  deep(see(tree));
  return out;
}

const MOST_SPACE = 100; // Levels that are moved in: the space of thousands would be most of the text
// `inner`: the loop that a plain `break` or `continue` means.
function* write(list, depth, out, to, inner = null) {
  const space = '  '.repeat(Math.min(depth, MOST_SPACE));
  const put = (t, { pc, pcs } = {}) => out.push({ text: space + t, pc, ...(pcs?.length && { pcs }) });
  const named = (kind, label) => {
    const own = inner && (kind === 'break' ? inner.breaks : inner.continues) === label;
    put(own ? `${kind};` : `${kind} ${to.names.get(label)};`);
  };
  for (const s of list) {
    if (s.plain) inLines(s.plain, to).forEach((t) => put(t, s.plain));
    else if (s.returns) put(`return ${to.show(s.returns)};`, { pcs: s.pcs });
    else if (s.back) put('return;');
    else if (s.stop !== undefined) put(`return stopped(${str(s.stop)});`);
    else if (s.leave !== undefined) named('break', s.leave);
    else if (s.again !== undefined) named('continue', s.again);
    else if (s.choose !== undefined) {
      put(`at = ${str(s.choose)};`);
      put('continue;');
    } else if (s.cases) {
      put(`for (let at = ${str(s.entry)}; ; ) {`);
      put('  switch (at) {');
      for (const c of s.cases) {
        put(`    case ${str(c.id)}:`);
        yield write(c.list, depth + 3, out, to, null);
      }
      put('  }');
      put('}');
    } else if (s.test) {
      put(`if (${to.show(s.test)}) {`, { pcs: s.pcs });
      yield write(s.yes, depth + 1, out, to, inner);
      for (let no = s.no; no.length;) {
        if (no.length === 1 && no[0].test) {
          put(`} else if (${to.show(no[0].test)}) {`, { pcs: no[0].pcs });
          yield write(no[0].yes, depth + 1, out, to, inner);
          no = no[0].no;
        } else {
          put('} else {');
          yield write(no, depth + 1, out, to, inner);
          no = [];
        }
      }
      put('}');
    } else if (s.loop) {
      const mine = { breaks: s.label, continues: s.label };
      const start = out.length;
      const head = s.until ? 'do {' : `while (${s.while ? to.show(s.while) : 'true'}) {`;
      put(head, { pcs: s.while && s.pcs });
      yield write(s.loop, depth + 1, out, to, mine);
      put(s.until ? `} while (${to.show(s.until)});` : '}', { pcs: s.until && s.pcs });
      const label = to.names.get(s.label);
      if (out.slice(start).some((l) => new RegExp(`(break|continue) ${label};`).test(l.text)))
        out[start].text = `${space}${label}: ${head}`;
    } else if (s.block) {
      put(`${to.names.get(s.label)}: {`);
      yield write(s.block, depth + 1, out, to, inner);
      put('}');
    }
  }
}

// Address, opcode, operands and what it does, one line for each instruction that ran.
// What an instruction writes, as statements. Its formulas speak of what was there before it, so where one of them reads
// what an earlier one has changed, all are written at once: `[r1, r2] = [r2, r1];`.
export function atOnce(effects, { show, statement }) {
  const reads = (e, place) => [e.f, ...(e.to[0] === 'cell' ? e.to.slice(1) : [])].some((f) => mentions(f, place));
  const isInOrder = (all) => all.every((e, n) => !all.slice(0, n).some((o) => changes(o).some((p) => reads(e, p))));
  const short = pushes(effects);
  if (isInOrder(short)) return short.map(statement).join(' ');
  const all = (of) => effects.map((e) => show(of(e))).join(', ');
  return `[${all((e) => e.to)}] = [${all((e) => e.f)}];`;
}
const mentions = (f, place) => [...walk(f)].some((g) => same(g, place));
// What is written behind the end of a list makes it longer.
function changes({ to }) {
  if (to[0] !== 'cell') return [to];
  const length = ['cell', to[1], ['num', 'length']];
  const [, , at] = to;
  const isBehind = same(at, length) || (at[0] === '+' && same(at[1], length) && isNum(at[2]) && at[2][1] >= 0);
  return isBehind ? [to, length] : [to];
}

export const formulasIn = (w) => {
  const effects = w.effects.flatMap((s) => [s.f, s.to, s.push, s.flag]);
  return [...w.conditions.map(([f]) => f), ...effects, ...w.calls, w.end.returns].filter(Array.isArray);
};
export function listing(instructions, found, names) {
  const { show, statement } = printer(names);
  const rows = [];
  for (const b of instructions) {
    const n = found.get(b.id);
    const ways = b.ways.map((w) => {
      const when = w.conditions.map(([f, answer]) => show(answer ? f : ['!', f])).join(' && ');
      const asked = w.conditions.map(([f]) => f);
      const parts = { calls: w.calls, effects: w.effects, asked, end: [w.end.returns].filter(Array.isArray) };
      const { calls, effects, inside } = resultsInPlace(parts, show);
      const does = atOnce(effects, { show, statement });
      const go = w.end.returns
        ? `return ${show(inside(w.end.returns))}`
        : w.end.go !== undefined
          ? `-> ${w.end.go}`
          : w.end.stop;
      const next = { to: w.end.go, call: w.end.call };
      return {
        when,
        does,
        go,
        next,
        ran: w.seen,
        calls,
        open: openParts(formulasIn(w), names),
      };
    });
    rows.push({
      id: b.id,
      pc: b.pc,
      at: n.at,
      opcode: n.kind,
      operands: n.operands,
      count: n.count,
      explained: !b.unexplained,
      goes: b.unexplained?.next,
      ways,
    });
  }
  return rows.sort((a, b) => a.pc - b.pc || (a.id < b.id ? -1 : 1));
}
