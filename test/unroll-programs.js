// Random instructions with loops of their own as core/src/loops gets them, and what they do when they run: the
// variables and lists behind them, each call with what it was given and with the list that the page can see, and where
// it goes on. Taking the loops apart must not change any of it.
import { randomFrom } from '../bench/blind/random.js';
import { change, num, UNKNOWN, walk } from '../src/formula.js';
import { CALC, Ref } from '../src/shadow.js';

const v = (name) => ['var', name];
const str = JSON.stringify;
const PC = 3;
const LENGTH = num('length');
const NOTHING = num(undefined);
const HOLDS_LIST = 20; // How far behind the instruction the program holds a list and no number
const OPERAND = ['cell', ['op', HOLDS_LIST], num(1)];
const SIGNS = '+ + + - * ^ & >>> === != < >='.split(' ');
const PLAIN = ['r0', 'r1', 'acc', 'i', 't'];
const LISTS = [v('a'), v('b'), ['object', 'stack'], ['object', 'page']];
const VIEWS = { Uint8Array, Int16Array, Float64Array, Uint32Array };
const MOST = 60; // Rounds of the instruction itself
const LONGEST = 1000; // Entries of a list

/** `{ n, blocks, lasting, tables, states }` for a seed: an instruction, and states to run it in */
export function instructionOf(seed) {
  const { below, pick } = randomFrom(seed);
  const program = Array.from({ length: 24 }, () => pick([0, 1, 2, 3, 4, 5, 130, 200]));
  program[PC + 1] = below(5);
  const isAlias = !below(4);
  const isLookedAt = !below(3); // The loop hangs on what the program holds, and not on the program alone
  const usesBuffers = !below(4);
  const makesList = !usesBuffers && !below(3);
  const hasSecond = !below(4); // Behind the loop there is another one
  const written = new Set();

  const cell = () => {
    const list = pick(LISTS);
    const key = [
      () => num(below(4)),
      () => v(pick(['i', 'r0'])),
      () => LENGTH,
      () => ['+', ['cell', list, LENGTH], num(pick([-1, -2]))],
      () => ['+', v(pick(['i', 'r0'])), num(1 + below(2))],
      () => ['cell', list, LENGTH],
    ][below(6)]();
    return ['cell', list, key];
  };
  // Whether something is in a list, in three ways of asking for it
  const looks = () => {
    const [list, key] = [pick(LISTS), num(below(4))];
    if (below(3)) return ['in', key, list];
    if (below(2)) return ['call', 'hasOwnProperty', list, key];
    return ['call', 'hasOwn', ['global', 'Object'], list, key];
  };
  const atom = (hasHere) =>
    [
      () => num(below(6)),
      () => v(pick(PLAIN)),
      () => v(pick(PLAIN)),
      cell,
      () => (hasHere ? ['at', below(2)] : ['op', 1 + below(3)]),
      () => v('key'),
      () => pick([OPERAND, OPERAND, looks()]),
    ][below(7)]();
  const value = (hasHere) => (below(2) ? atom(hasHere) : [pick(SIGNS), atom(hasHere), atom(hasHere)]);
  const callOf = (hasHere) =>
    [
      () => ['invoke', ['global', 'log'], NOTHING, value(hasHere)],
      () => ['invoke', ['global', 'log'], NOTHING, value(hasHere)],
      () => ['fresh', 'array'],
      () => ['new', ['global', 'Array'], num(below(3))],
      () => ['invoke', ['global', 'log'], NOTHING, pick([...LISTS, v('m')])],
      () => ['list', ['spread', pick([...LISTS, v('m')])]],
    ][below(6)]();
  // What one round does. The effects speak of what was there when it began.
  const round = (hasHere, more = []) => {
    const calls = Array.from({ length: below(3) ? 0 : 1 + below(2) }, () => ({ f: callOf(hasHere) }));
    const effects = [];
    const put = (to, f, since) => {
      const place = to[0] === 'var' ? to[1] : str(to);
      if (effects.some((e) => e.place === place)) return;
      if (to[0] === 'var') written.add(place);
      effects.push({ place, target: to[0] === 'var' ? null : to.slice(1), f, since });
    };
    for (const [to, f] of more) put(to, f, calls.length);
    for (let left = 1 + below(3); left--;) {
      const since = below(calls.length + 1);
      const f = since && !below(2) ? ['result', below(since)] : value(hasHere);
      const isList = f[0] === 'result' && calls[f[1]].f[0] !== 'invoke';
      const to = isList ? v(pick(['a', 'm'])) : below(2) ? v(pick(PLAIN.slice(0, 3))) : cell();
      if (to[2]?.[1] === 'length') put(to, ['+', to, num(-1)], since);
      else put(to, f, since);
    }
    return { calls, effects: effects.sort((a, b) => a.since - b.since) };
  };
  const way = (conditions, does, rest) => ({ conditions, ...does, next: undefined, proven: true, ...rest });
  const next = () => ['pc', 2 + below(3)];

  // The buffer that a loop fills with bytes of the program, and the number that is read out of it
  const view = pick(['Float64Array', 'Uint32Array', 'Int16Array']);
  const size = VIEWS[view].BYTES_PER_ELEMENT;
  const buffer = {
    calls: [{ f: ['new', ['global', 'Uint8Array'], num(size)] }],
    effects: [{ place: 'm', target: null, f: ['result', 0], since: 1 }],
  };
  const limit = usesBuffers ? num(size) : isLookedAt ? pick([v('r0'), ['cell', v('b'), num(0)]]) : ['op', 1];
  const test = below(4) ? ['<', v('i'), limit] : ['===', ['&', ['at', 0], num(128)], num(0)];
  const turn = round(true, [[v('i'), ['+', v('i'), num(1)]]]);
  if (usesBuffers) turn.effects.unshift({ place: 'fill', target: [v('m'), v('i')], f: ['at', 0], since: 0 });
  const end = round(true);
  if (usesBuffers) {
    const n = end.calls.length;
    end.calls.push({ f: ['new', ['global', view], ['cell', v('m'), num('buffer')]] });
    end.effects = end.effects.filter((e) => e.place !== 'acc');
    end.effects.push({ place: 'acc', target: null, f: ['cell', ['result', n], num(0)], since: n + 1 });
  }
  const goes = { ends: 'loop', here: ['here', 1] };
  // A list that the instruction makes itself, fills in the loop and looks at behind it
  if (makesList) {
    const m = v('m');
    const into = below(2) ? v('i') : pick([num(below(3)), ['cell', m, LENGTH]]);
    turn.effects.push({ place: 'entry', target: [m, into], f: value(true), since: turn.calls.length });
    const seen = [
      ['cell', m, LENGTH],
      ['cell', m, num(below(4))],
      ['cell', m, v('i')],
    ][below(3)];
    if (below(2)) turn.effects.push({ place: 'acc', target: null, f: seen, since: turn.calls.length });
    turn.effects = turn.effects.filter((e, n, all) => all.findLastIndex((o) => o.place === e.place) === n);
    end.effects = end.effects.filter((e) => e.place !== 'r1');
    end.effects.push({ place: 'r1', target: null, f: seen, since: end.calls.length });
  }
  const loop = [way([[test, true]], turn, goes)];
  if (!below(4)) {
    // A second way through the loop
    const asked = [pick(['===', '<']), below(2) ? ['at', 0] : v('i'), num(below(4))];
    loop[0].conditions.push([asked, true]);
    loop.push(way([[test, true], [asked, false]], round(true, [[v('i'), ['+', v('i'), num(1)]]]), goes)); // prettier-ignore
  }
  const last = below(5) ? { next: next() } : { ends: { returns: value(true) } };
  loop.push(way([[test, false]], end, hasSecond ? { ends: 'search', here: ['here', below(2)] } : last));
  const holds = ['<', v('i'), pick([v('r0'), num(6), ['cell', v('b'), num(0)]])];
  const search = [
    way([[holds, true]], round(true, [[v('i'), ['+', v('i'), num(1)]]]), { ends: 'search', here: ['here', below(2)] }),
    way([[holds, false]], round(true), last),
  ];
  const first = round(false, [[v('i'), num(0)]]);
  if (usesBuffers) [first.calls, first.effects] = [buffer.calls, [...buffer.effects, first.effects.find((e) => e.place === 'i')]]; // prettier-ignore
  first.effects = first.effects.map((e) => ({ ...e, since: Math.min(e.since, first.calls.length) }));
  if (makesList) {
    first.effects = first.effects.filter((e) => e.place !== 'm');
    first.effects.push({ place: 'm', target: null, f: ['result', first.calls.length], since: first.calls.length + 1 });
    first.calls.push({
      f: pick([
        ['fresh', 'array'],
        ['new', ['global', 'Array'], num(below(3))],
      ]),
    });
    written.add('m');
  }
  const enters = { ends: 'loop', here: ['pc', 4] };
  const ways = [way([], first, enters)];
  if (!below(4)) {
    const asked = ['<', v('r1'), num(3)];
    ways[0].conditions.push([asked, true]);
    ways.push(below(2) ? way([[asked, false]], round(false), { next: next() }) : way([[asked, false]], round(false, [[v('i'), num(1)]]), enters)); // prettier-ignore
  }

  const mayFail = failing(loop[0], randomFrom(seed ^ 0x5bd1e995), hasSecond);
  if (mayFail) loop.unshift(mayFail);

  const stateOf = (random) => {
    const list = () => Array.from({ length: 1 + random(4) }, () => random(6));
    const [a, b, stack, page] = [list(), list(), list(), list()];
    const vars = { a, b: isAlias ? a : b, r0: random(5), r1: random(6), acc: random(9), i: 0, t: 7, key: 5 };
    return { vars: new Map(Object.entries({ ...vars, m: undefined })), objects: new Map([['stack', stack], ['page', page]]) }; // prettier-ignore
  };
  const states = Array.from({ length: 6 }, () => stateOf(below));
  const isSet = (f) => f[0] === 'object' || (f[0] === 'var' && !written.has(f[1]));
  const valueOf = (f) => (f[0] === 'object' ? states[0].objects.get(f[1]) : states[0].vars.get(f[1]));
  const tables = {
    isApart: (f, g) => {
      const [a, b] = [f, g].map((h) => (isSet(h) ? valueOf(h) : null));
      return Array.isArray(a) && Array.isArray(b) && a !== b;
    },
    isArray: (f) => isSet(f) && Array.isArray(valueOf(f)),
    isKept: (f) => f[0] === 'object' && f[1] === 'stack',
  };
  const n = {
    pc: PC,
    opcode: program[PC],
    bytes: new Map([...program.entries(), [PC + HOLDS_LIST, Object.create(Ref.prototype)]]),
    key: new Map(written.has('key') ? [] : [[str(v('key')), 5]]),
    operands: new Map([[str(OPERAND), 3]]),
    ways,
    paths: new Map(),
    ...(mayFail && { isCaught: true }),
  };
  const blocks = new Map([['loop', loop], ...(hasSecond ? [['search', search]] : [])]);
  const lasting = new Set(['a', 'b', 'r0', 'r1', 'acc']);
  // The same as `tables` for a program that cannot call it
  const lists = [...LISTS, v('m')];
  const says = {
    bytes: n.bytes,
    apart: lists.flatMap((f) => lists.filter((g) => tables.isApart(f, g)).map((g) => [f, g])),
    arrays: lists.filter((f) => tables.isArray(f)),
    kept: lists.filter((f) => tables.isKept(f)),
  };
  const given = { seed, n, blocks, lasting, tables, says, program, states };
  const path = run(given, states[0])?.path;
  if (path) n.paths.set('recorded', path);
  return given;
}

// At the end of some rounds something is called that fails for an odd number, and a handler catches it. Gives the way
// where it does, with the error as what the call gave. `turn` only gets the call: no way says that nothing failed.
function failing(turn, { below, pick }, hasSecond) {
  if (below(3)) return null;
  const k = turn.calls.length;
  const given = pick([v('i'), v('r0'), ['at', 0], ['cell', v('b'), num(0)], ['+', v('i'), v('r1')]]);
  turn.calls.push({ f: ['invoke', ['global', 'fails'], NOTHING, given] });
  const isFree = !turn.effects.some((e) => e.place === 'r1');
  const caught = { place: 'r1', target: null, f: pick([['result', k], num(9)]), since: k + 1 };
  const { ends: _ends, here: _here, ...way } = turn;
  return {
    ...way,
    conditions: [...turn.conditions, [['threw', k], true]],
    effects: [...turn.effects, ...(isFree ? [caught] : [])],
    // The address of a handler lies in memory.
    ...(hasSecond && below(2) ? { ends: 'search', here: ['cell', v('b'), num(0)] } : { next: ['pc', 9] }),
  };
}
const fails = ([op, name, , x], value) => op === 'invoke' && name[1] === 'fails' && value(x) % 2 === 1;

class Unclear extends Error {}
// A formula in a loop, for the one time that `known` tells of
const withKnown = (f, known, bytes) =>
  change(f, (g) => {
    if (g[0] === 'var') return known.has(str(g)) ? num(known.get(str(g))) : g;
    if ((g[0] !== 'here' && g[0] !== 'at') || !known.has('here')) return g;
    const address = known.get('here') + g[1];
    if (g[0] === 'here') return num(address);
    return isKnown(bytes.get(address)) ? num(bytes.get(address)) : g;
  });
// Runs one round after another. Gives what can be seen behind it, or null if no way leads on or it takes too long.
// `known`: what the core says about the loops that it left.
export function run({ n, blocks, program }, state, { ways = n.ways, known, isTogether } = {}) {
  const [vars, objects] = copied(state);
  const log = [];
  const path = [];
  const calls = { made: 0 };
  let here;
  for (let turn = 0; ways; turn++) {
    if (turn > MOST) return null;
    const before = new Map([...vars.values(), ...objects.values()].filter(isList).map((list) => [list, list.slice()]));
    const was = new Map(vars);
    const results = [];
    // As it was when the round began. One that the round made itself has nothing else.
    const heldBy = (list) => before.get(list) ?? (typeof list === 'object' && list ? list : {});
    const value = (f) => {
      const [op, a, b, c] = f;
      if (op === 'num') return a;
      if (op === 'var') return was.get(a);
      if (op === 'object') return objects.get(a);
      if (op === 'op') return program[n.pc + a];
      if (op === 'pc') return n.pc + a;
      if (op === 'here' || op === 'at') {
        if (here === undefined) throw new Unclear();
        return op === 'here' ? here + a : program[here + a];
      }
      if (op === 'result') {
        if (!(a in results)) throw new Unclear();
        return results[a];
      }
      if (op === 'global') return a;
      if (op === 'in') return a[1] in heldBy(value(b));
      if (op === 'cell') {
        if (a[0] === 'op') return n.operands.get(str(f));
        const [list, key] = [value(a), value(b)];
        if (key === 'buffer') return list?.buffer;
        if (typeof list !== 'object' || list === null) return undefined;
        const held = before.get(list) ?? list;
        return Object.hasOwn(held, key) || (ArrayBuffer.isView(held) && key in held) ? held[key] : undefined;
      }
      if (op === 'call' && a === 'max') return Math.max(...f.slice(3).map(value));
      if (op === 'call') return Object.hasOwn(heldBy(value(f.at(-2))), f.at(-1)[1]);
      if (op === 'fresh') return [];
      if (op === 'list') {
        const list = value(a[1]);
        if (!Array.isArray(list)) throw new Unclear(); // The script fails here
        return [...list]; // As it is by now, like any call
      }
      if (op === 'new' && a[1] === 'Array') return new Array(value(b));
      if (op === 'new') return new VIEWS[a[1]](value(b));
      if (op === 'invoke') {
        log.push(`${show(value(c.length ? f[3] : c))} ${show(objects.get('page'))}`);
        return 100 + calls.made++;
      }
      return CALC[op](...f.slice(1).map((g) => value(g)).map((x) => (typeof x === 'object' ? 'a list' : x))); // prettier-ignore
    };
    // A question about something that the way itself makes needs it first, so nothing is known without it.
    const holds = (w) =>
      w.conditions.every(([f, answer]) => {
        if (f[0] !== 'threw') return !!value(f) === answer;
        const { f: call } = w.calls[f[1]];
        return [...walk(call)].some(([op]) => op === 'result') || fails(call, value) === answer;
      });
    const way = ways.find(holds);
    if (!way) return null;
    path.push(way);
    const does = way.effects.map((e, k) => ({ ...e, k }));
    const put = ({ target, place, f }) => {
      const x = value(f);
      if (!target) return () => vars.set(place, x);
      const [list, key] = target.map(value);
      return () => {
        if (typeof list !== 'object' || list === null) throw new Unclear(); // The script fails here
        const n = key === 'length' ? x : key;
        if (!(Number.isInteger(n) && n >= 0 && n <= LONGEST)) throw new Unclear();
        list[key] = x;
      };
    };
    const places = new Set();
    for (let k = 0; k <= way.calls.length; k++) {
      const all = does.filter((e) => (e.since ?? 0) === k);
      const todo = all.map(put);
      // The lift names no place twice in one round. In a random one two formulas can.
      if (!isTogether)
        for (const { target } of all) {
          if (!target) continue;
          const [list, key] = target.map(value);
          if (places.has(list) && (key === 'length' || places.has('length'))) throw new Unclear();
          const place = `${[...before.keys()].indexOf(list)} ${key}`;
          if (places.has(place)) throw new Unclear();
          [list, place, ...(key === 'length' ? ['length'] : [])].forEach((p) => places.add(p));
        }
      todo.forEach((go) => go());
      if (k === way.calls.length) continue;
      const { f } = way.calls[k];
      results.push(value(f));
      // Nobody recorded what comes behind it.
      if (fails(f, value) !== way.conditions.some(([[op, n]]) => op === 'threw' && n === k)) return null;
      if (fails(f, value)) results[k] = 'an error';
    }
    const goal = way.next && value(way.next);
    const returns = way.ends?.returns && value(way.ends.returns);
    here = known ? undefined : way.here && value(way.here);
    if (typeof way.ends === 'string') {
      const fill = (f) => withKnown(f, known.get(way.ends), n.bytes);
      ways = blocks.get(way.ends) ?? [];
      if (known) ways = ways.map((w) => filled(w, fill));
      if (known) here = undefined;
      continue;
    }
    return { path, seen: { goal, returns: show(returns), log, vars, objects } };
  }
  return null;
}
const filled = (w, fill) => ({
  ...w,
  conditions: w.conditions.map(([f, ...rest]) => [fill(f), ...rest]),
  effects: w.effects.map((e) => ({ ...e, target: e.target?.map(fill) ?? null, f: fill(e.f) })),
  calls: w.calls.map((c) => ({ ...c, f: fill(c.f) })),
  next: w.next && fill(w.next),
  ends: w.ends?.returns ? { returns: fill(w.ends.returns) } : w.ends,
});
/** The same as `run`, or what stopped it */
export function tried(given, state, about) {
  try {
    return run(given, state, about) ?? 'no way';
  } catch (e) {
    if (e instanceof Unclear) return 'unclear';
    throw e;
  }
}
const isList = (x) => Array.isArray(x);
const show = (x) => {
  if (ArrayBuffer.isView(x)) return `view ${x.constructor.name}`;
  if (isList(x)) return `[${Array.from(x, (y) => show(y)).join()}]`;
  return Object.is(x, -0) ? '-0' : typeof x === 'string' ? str(x) : String(x);
};
function copied({ vars, objects }) {
  const lists = new Map();
  const copy = (x) => {
    if (!isList(x)) return x;
    if (!lists.has(x)) lists.set(x, x.slice());
    return lists.get(x);
  };
  return [vars, objects].map((all) => new Map([...all].map(([name, x]) => [name, copy(x)])));
}
/** What is left to see: which variables hold the same list belongs to it. */
export function shown({ goal, returns, log, vars, objects }, lasting) {
  const lists = new Map();
  const name = (x) => {
    if (!isList(x)) return show(x);
    if (!lists.has(x)) lists.set(x, lists.size);
    return `list ${lists.get(x)}: ${show(x)}`;
  };
  const all = [...objects, ...[...vars].filter(([key]) => lasting.has(key))];
  return [`goes to ${goal}`, `gives ${returns}`, ...log, ...all.map(([key, x]) => `${key} = ${name(x)}`)].join('\n');
}
const isKnown = (x) => x !== undefined && x !== UNKNOWN && !(x instanceof Ref);
/**
 * What came of an instruction without its loops: { is: 'stays' | 'unclear' | 'endless' | 'same' | 'other', why }.
 * `made`: what the core made of it, or null
 */
export function compared(given, made) {
  const { lasting, states } = given;
  const recorded = tried(given, states[0]);
  if (typeof recorded === 'string') return { is: 'unclear' }; // Nobody can have recorded a loop that never ends
  if (!made) return { is: 'stays' };
  let compares = 0;
  for (const state of states) {
    const [was, now] = [tried(given, state), tried(given, state, { ...made, isTogether: true })];
    if (typeof was === 'string' || typeof now === 'string') continue;
    const [a, b] = [was, now].map(({ seen }) => shown(seen, lasting));
    if (a !== b) return { is: 'other', why: `with its loop:\n${a}\nwithout:\n${b}` };
    compares++;
  }
  return { is: 'same', compares, made };
}
