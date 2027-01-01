// Lifts that no VM gave: those of small VMs with random changes in them, such as a key that moves on at each step, a
// count of a loop that pauses, ways that look the same, and values that no formula predicts.
import { num } from '../src/flow.js';
import { same } from '../src/formula.js';
import { Ref } from '../src/shadow.js';
import { PERHAPS } from '../src/unroll.js';

const v = (name) => ['var', name];
const START = 'start';
const LENGTH = num('length');

/** The same lift, so that a change in it leaves the first one as it was */
function copyOf(lifted) {
  const ofStretch = (s) => ({
    at: s.at,
    path: s.path,
    conditions: [...s.conditions],
    effects: s.effects.map((e) => ({ ...e })),
    calls: s.calls.map((c) => ({ ...c })),
    next: s.next,
    ends: s.ends,
    here: s.here,
    aliases: s.aliases.map((a) => [...a]),
    reads: new Map(s.reads),
    ...(s.began && { began: new Map(s.began) }),
    aside: [...s.aside],
    known: new Map(s.known),
    counter: { ...s.counter },
  });
  const steps = lifted.steps.map((step) => ({
    ...step,
    ...(step.puts && { puts: step.puts.map((put) => [...put]) }),
    stretches: step.stretches.map(ofStretch),
  }));
  const copies = new Map(lifted.steps.map((step, n) => [step, steps[n]]));
  return {
    dispatch: { ...lifted.dispatch },
    runs: lifted.runs.map((run) => {
      const [outputs, constants, things] = [new Map(run.outputs), new Set(run.constants), new Map(run.things)];
      const parent = run.parent && { ...run.parent, step: copies.get(run.parent.step) };
      return { ...run, outputs, constants, things, parent, scopes: new Map(run.scopes) };
    }),
    steps,
    listed: new Set(lifted.listed),
    isHandler: lifted.isHandler,
  };
}

/** A lift with a few changes. `below(n)`: a random number below n */
export function changed(lifted, below) {
  const one = copyOf(lifted);
  const pick = (list) => list[below(list.length)];
  const all = one.steps.flatMap((step) => step.stretches.map((s) => ({ step, s })));
  const formulas = all.flatMap(({ s }) => [...s.effects.map((e) => e.f), ...s.conditions.map(([f]) => f)]);
  const kinds = [...new Set(one.steps.map((step) => step.kind))];
  const some = () => pick(all).s;
  const names = [...new Set(all.flatMap(({ s }) => s.effects.filter((e) => !e.target).map((e) => e.place)))];
  // Something that each step does to a variable: `f` and what it gives, by the value before
  const eachStep = (place, first, f, next, isFor = () => true) => {
    let held = first;
    one.steps.forEach(({ kind, stretches }, n) => {
      if (n === 0) stretches[0].reads.set(place, held);
      if (!isFor(kind)) return;
      held = next(held, n);
      stretches.at(-1).effects.push({ place, target: null, f, v: held, since: 0 });
    });
  };
  const inEach = (f, make) => {
    const change = (g) => {
      if (!Array.isArray(g)) return g;
      const now = g.map(change);
      return make(now) ?? now;
    };
    return change(f);
  };
  const CHANGES = [
    // A key, and operands that are decoded with it. `key - key` leaves each operand as it was.
    () => {
      const isCell = !below(3);
      const [place, key] = isCell ? ['9999.7', ['cell', v('machine'), num(7)]] : ['key', v('key')];
      // What each step does to the key, and what that gives
      const [by, next] = pick([
        [['+', key, num(7)], (k) => k + 7],
        [['+', ['*', key, num(3)], ['pc', 0]], (k, n) => k * 3 + one.steps[n].pc],
        [num(5), () => 5],
        [num(NaN), () => NaN],
        [['*', key, num(-1)], (k) => -k],
      ]);
      let held = below(2);
      one.steps.forEach(({ stretches }, n) => {
        if (n === 0) stretches[0].reads.set(place, held);
        held = next(held, n) % 1e9;
        const target = isCell ? key.slice(1) : null;
        stretches.at(-1).effects.push({ place, target, f: by, v: held, since: 0 });
      });
      const decode = (g) => (g[0] === 'op' && below(2) ? ['^', g, ['-', key, key]] : null);
      for (const { s } of all) {
        s.effects = s.effects.map((e) => (e.f === by ? e : { ...e, f: inEach(e.f, decode) }));
        if (below(2)) s.next &&= inEach(s.next, decode);
      }
    },
    // Another one that only some opcodes write, with what they read
    () =>
      eachStep(
        'mode',
        0,
        pick([['op', 1], num(4), ['+', v('mode'), num(1)]]),
        () => below(5),
        (k) => k === kinds[0],
      ),
    // The count of a loop that pauses
    () => {
      one.dispatch.isPausing = true;
      eachStep('left', 1000, ['-', v('left'), num(1)], (n) => n - 1);
      let left = 1000;
      const isUsed = !below(3);
      for (const step of one.steps) {
        step.stretches[0].conditions.push([['>', v('left'), num(below(2) ? 0 : 990)], left > 990 || !below(4)]);
        if (isUsed) step.stretches[0].conditions.push([['>', v('left'), v(pick(names))], !!below(2)]);
        left--;
      }
    },
    () => {
      for (const { s } of all) if (!below(2)) s.path = '';
    },
    () => {
      for (const { step, s } of all) if (step.kind === kinds[0]) s.path = pick(['', 'a']);
    },
    () => some().conditions.push([pick(formulas), !!below(2)]),
    () => {
      const s = some();
      s.conditions = s.conditions.slice(1);
    },
    () => {
      const s = some();
      if (s.effects.length) pick(s.effects).f = pick(formulas);
    },
    () => {
      const s = some();
      if (s.effects.length) pick(s.effects).v = pick([undefined, NaN, -0, 'a', 7, null]);
    },
    () => {
      const s = some();
      s.effects.splice(below(s.effects.length + 1), 1);
    },
    // Written to a place that nobody can work out
    () => {
      for (const { s } of all)
        for (const e of s.effects) if (e.target && !below(3)) e.target = [e.target[0], ['given', 'x']];
    },
    // Two operands that name one place, in some of the steps
    () => {
      for (const { s } of all) {
        const f = ['===', ['op', 1 + below(2)], ['op', 2 + below(2)]];
        if (below(3)) s.aliases.push([f, !below(3), !below(2), !below(2)]);
      }
    },
    // A list that is read at its end, and one way for an empty one
    () => {
      const list = v(pick(names));
      const length = ['cell', list, LENGTH];
      for (const { s } of all) {
        if (!below(3)) s.conditions.push([length, !!below(2)]);
        if (!below(3))
          s.effects.push({ place: '5.length', target: [list, LENGTH], f: ['+', length, num(-1)], v: 3, since: 0 });
        if (!below(4))
          s.effects.push({ place: '6.length', target: [list, LENGTH], f: length, v: 3, since: 0, low: below(2) });
      }
    },
    () => {
      for (const { s } of all) if (!below(6)) s.next = null;
    },
    () => {
      for (const { step, s } of all)
        if (step.next !== undefined && !below(2)) s.conditions.push([['===', ['to'], num(step.next)], true]);
    },
    // Each instruction is a list of its own, and sometimes one writes into it
    () => {
      const inside = (g) => (g[0] === 'op' ? ['cell', ['op', 0], num(g[1])] : null);
      for (const { s } of all) {
        s.effects = s.effects.map((e) => ({
          ...e,
          f: inEach(e.f, inside),
          target: e.target && inEach(e.target, inside),
        }));
        s.next &&= inEach(s.next, inside);
        if (!below(40)) s.effects.push({ place: '8.1', target: [['op', 0], num(1)], f: num(3), v: 3, since: 0 });
        if (!below(40)) s.calls.push({ f: ['invoke', ['global', 'log'], num(undefined), ['op', 0]], v: undefined });
      }
    },
    // A key in a list, that some step writes at an address which it worked out
    () => {
      const key = ['cell', v('machine'), num(7)];
      let held = 1;
      one.steps.forEach(({ stretches }, n) => {
        if (n === 0) stretches[0].reads.set('9999.7', held);
        held += 7;
        const target = below(30) ? key.slice(1) : [key[1], ['+', ['op', 1], ['op', 2]]];
        stretches.at(-1).effects.push({ place: '9999.7', target, f: ['+', key, num(7)], v: held, since: 0 });
      });
      for (const { s } of all) if (below(2)) s.next &&= ['+', s.next, ['-', key, key]];
    },
    // The variable of the place in the program is one like any other
    () => {
      one.runs[0].pc = 'pc-name';
      one.steps.forEach(({ stretches, pc }, n) => {
        if (n === 0) stretches[0].reads.set('pc-name', pc);
        stretches.at(-1).effects.push({ place: 'last', target: null, f: v('pc-name'), v: below(4) ? pc : 1, since: 0 });
      });
    },
    () => one.runs[0].outputs.set('more', pick(formulas)),
    () => one.runs[0].constants.add(pick(names)),
    () => {
      for (const { s } of all) if (s.at !== START && !below(2)) s.here = ['here', below(3)];
    },
    // Something that everything asks, and that nothing changes
    () => {
      for (const { s } of all) if (s.at === START) s.conditions.push([v('running'), true]);
      one.steps[0].stretches[0].reads.set('running', true);
    },
    () => {
      pick(one.steps).pc = pick(one.steps).pc;
    },
    () => {
      for (const step of one.steps) if (!below(4)) step.kind = kinds[0];
    },
    // What a function of others writes is an entry of an object, never a variable of the VM.
    () => some().aside.push([pick(all.flatMap(({ s }) => [...s.reads.keys()].filter((name) => /^\d/.test(name)))), below(9)]), // prettier-ignore
  ];
  // What a list of the VM is called, and the objects in it
  const program = one.runs[0].memory;
  const lists = names.filter((name) => all.some(({ s }) => s.reads.get(name) instanceof Ref));
  const swap = (from, to) => {
    const other = (g) => (same(g, from) ? to : null);
    for (const { s } of all) {
      s.conditions = s.conditions.map(([f, answer]) => [inEach(f, other), answer]);
      s.effects = s.effects.map((e) => ({ ...e, f: inEach(e.f, other), target: e.target && inEach(e.target, other) }));
      s.calls = s.calls.map((c) => ({ ...c, f: inEach(c.f, other) }));
      s.next &&= inEach(s.next, other);
    }
  };
  // A lift has one Ref for each object.
  const objects = new Map();
  const objectOf = (id, ...is) => {
    if (!objects.has(id)) objects.set(id, new Ref(id, ...is));
    return objects.get(id);
  };
  const CHANGES_OF_PLACES = [
    // Which handler a number leads to changes while the program runs.
    () => {
      const held = new Map();
      const [places, handlers] = [['5.1', '5.2', '5.3'].slice(below(2)), ['h1', 'h2', 'h3'].slice(below(2))];
      const isRare = 2 + below(12);
      for (const step of one.steps) {
        const place = places[kinds.indexOf(step.kind) % places.length];
        if (!held.has(place)) held.set(place, pick(handlers));
        if (below(8)) step.from = [place, held.get(place)];
        if (below(isRare)) continue;
        const [to, handler] = [pick(places), pick(handlers)];
        step.puts = [[to, handler, below(3) ? (held.get(to) ?? null) : null]];
        held.set(to, handler);
      }
    },
    // A program that names its registers sometimes as texts, and a way for those that are the same
    () => {
      if (!(program instanceof Ref)) return;
      const f = ['===', ['op', 1], ['op', 2]];
      for (const { s, step } of all) {
        for (const n of [1, 2]) {
          const place = `${program.id}.${step.pc + n}`;
          if (s.reads.has(place)) s.reads.set(place, pick([below(2), String(below(2))]));
        }
        const [a, b] = [1, 2].map((n) => s.reads.get(`${program.id}.${step.pc + n}`));
        if (a !== undefined && b !== undefined) s.aliases.push([f, String(a) === String(b), true, true]);
      }
    },
    // The program writes operands of its own.
    () => {
      if (!(program instanceof Ref)) return;
      const code = v('code');
      one.steps[0].stretches[0].reads.set('code', program);
      const isEach = !below(2);
      one.steps.forEach((step, n) => {
        const [s, at] = [step.stretches[0], step.pc + 1 + below(2)];
        const [value, address] = [below(3) ? n : 2, `${program.id}.${at}`];
        if (isEach || !below(3)) s.reads.set(address, value);
        if (!below(3)) {
          const next = pick(one.steps).pc + 1 + below(2);
          const target = below(6) ? [code, num(next)] : [v('other'), num(next)];
          s.effects.push({ place: `${program.id}.${next}`, target, f: num(n), v: n, since: 0 });
        }
      });
    },
    // Lists that lie in the object of the interpreter, `this.stack`
    () => {
      const list = pick(lists.length ? lists : names);
      const [self, key] = [v('f1.<this>'), num(pick(['stack', 'code', '3']))];
      const owner = objectOf(7001, 'object');
      const known = all.find(({ s }) => s.reads.has(list))?.s.reads.get(list);
      const held = pick([known, known, objectOf(7004, 'Array'), objectOf(7004, 'Array'), objectOf(7005, 'function')]);
      swap(v(list), ['cell', self, key]);
      const first = one.steps[0].stretches[0];
      first.reads.set('f1.<this>', below(12) ? owner : 5);
      first.reads.set(`7001.${key[1]}`, held);
      if (!below(3)) for (const run of one.runs) run.things.set('owner', below(3) ? owner : objectOf(7002, 'object'));
      const write = { f: num(1), v: below(2) ? held : 1, since: 0 };
      if (!below(5)) some().effects.push({ ...write, place: `7001.${key[1]}`, target: [self, key] });
      if (!below(5)) some().effects.push({ ...write, place: 'f1.<this>', target: null });
      if (!below(4)) some().reads.set('7003.4', held); // It lies somewhere else as well.
      if (!below(4)) some().reads.set('7003.5', owner);
      if (!below(4)) some().aside.push(['7001.9', held]);
      if (!below(4))
        some().calls.push({ f: ['call', 'send', num(undefined), pick([self, ['cell', self, key]])], v: undefined });
      if (held instanceof Ref && !below(6)) one.listed.add(held.id);
    },
    // Another run of the same function, that can find other objects
    () => {
      const [first] = one.runs;
      const last = Math.max(...one.steps.map((step) => step.at));
      const others = new Map();
      const other = (value) => {
        if (!(value instanceof Ref) || value === program || value.what === 'text' || below(6)) return value;
        if (!others.has(value.id)) others.set(value.id, objectOf(8000 + value.id, value.what, value.about));
        return others.get(value.id);
      };
      const index = one.runs.length;
      const ofIt = one.steps.filter((step) => step.run === first.index);
      const things = new Map([...first.things].map(([name, value]) => [name, other(value)]));
      one.runs.push({ ...first, index, things, from: last + 1, until: Infinity });
      first.until = Math.min(first.until ?? Infinity, last);
      for (const step of copyOf({ ...one, steps: ofIt }).steps) {
        for (const s of step.stretches) {
          s.reads = new Map([...s.reads].map(([place, value]) => [place, other(value)]));
          if (!below(9)) s.effects = s.effects.slice(1);
        }
        one.steps.push({ ...step, run: index, at: step.at + last + 1 });
      }
    },
    // Two writes to one place, with a call between them that may have seen the first
    () => {
      const list = v(pick(names));
      const key = pick([num(1), ['op', 1]]);
      const given = pick([list, ['cell', list, key], num(3)]);
      const call = pick([
        { f: ['call', 'send', num(undefined), given], v: undefined },
        { f: ['new', 'Array', list], v: undefined },
        // What is a step as well: a read that failed, one behind a call that moved the list, and a call that did
        { f: ['cell', num(null), key], v: undefined, isTried: true },
        { f: ['call', 'send', num(undefined), num(3)], v: undefined, isTried: true },
        { f: ['cell', list, num(1)], v: 3, key: pick([1, 1, 2]), moves: true },
        { f: ['call', 'shift', list], v: 1, moves: true },
      ]);
      const hasThrown = below(3) ? null : !below(4);
      for (const { s } of all) {
        if (below(3)) continue;
        const since = s.calls.length;
        const place = `6001.${below(2)}`;
        s.effects.push({ place, target: [list, key], f: num(1), v: 1, since, isSeen: pick([true, PERHAPS, PERHAPS]) });
        if (below(4)) s.calls.push({ ...call, ...(!below(4) && { isTried: !call.isTried }) });
        // Only what is a step can fail.
        if (hasThrown !== null && s.calls.length > since && below(4))
          s.conditions.push([['threw', since], hasThrown && !!below(4)]);
        if (below(4)) s.effects.push({ place, target: [list, key], f: num(2), v: 2, since: s.calls.length });
      }
    },
    // The same in every step of one opcode: a place that is written two or three times, or gets what it held
    () => {
      const kind = pick(kinds);
      const list = v(pick(names));
      const key = pick([num(1), num('length'), ['op', 1]]);
      const calls = pick([[], [['call', 'send', num(undefined), list]], [['call', 'send', num(undefined), num(3)]]]);
      const isSeen = pick([undefined, undefined, true, PERHAPS]);
      const times = below(4);
      for (const { s } of all.filter(({ step }) => step.kind === kind)) {
        const add = (f, value, more) =>
          s.effects.push({ place: '6001.1', target: [list, key], f, v: value, since: s.calls.length, ...more });
        if (!times) add(['cell', list, key], 1);
        if (times) add(num(1), 1, { isSeen });
        for (const f of calls) s.calls.push({ f, v: undefined });
        for (let n = 1; n < times; n++) add(num(n + 1), n + 1);
      }
    },
    // One opcode asks something of a list of the interpreter, and an operand of another one is an object
    () => {
      const kind = pick(kinds);
      const asked = ['cell', v('flags'), num(below(2))];
      const isOften = !below(3);
      one.steps[0].stretches[0].reads.set('flags', objectOf(7201, 'Array'));
      one.steps[0].stretches[0].reads.set(`7201.${asked[2][1]}`, 1);
      all.forEach(({ s, step }, n) => {
        if (step.kind === kind && s.at === START) {
          const answer = isOften ? n % 2 === 0 : true;
          s.conditions.push([asked, answer]);
          s.path += answer ? ' yes' : ' no';
        } else if (program instanceof Ref && !below(8)) {
          s.reads.set(`${program.id}.${step.pc + 1}`, objectOf(7202, 'object'));
        }
      });
    },
    // A question whether something is there, before anything wrote it
    () => {
      const [scope, name] = [objectOf(7101, pick(['object', 'object', 'Array'])), num(pick(['x', 'toString', 4]))];
      const f = pick([
        ['in', name, v('scope')],
        ['call', 'hasOwn', num(undefined), v('scope'), name],
        ['call', 'has', v('scope'), name],
        ['call', 'hasOwnProperty', v('scope'), name],
        ['in', ['cell', v('registers'), ['op', 1]], v('scope')],
      ]);
      one.steps[0].stretches[0].reads.set('scope', scope);
      for (const { s } of all) {
        if (!below(4)) s.conditions.push([f, !!below(6)]);
        const cell = { place: `7101.${name[1]}`, target: [v('scope'), name] };
        if (!below(8)) s.effects.push({ ...cell, f: num(1), v: 1, since: 0 });
        if (!below(8)) s.effects.push({ ...cell, target: [v('other'), ['op', 1]], f: num(1), v: 1, since: 0 });
      }
    },
    // What the interpreter asks of itself: a constant, a table of handlers, its program
    () => {
      const asked = pick([
        ['<', v('limit'), num(90)],
        ['===', ['cell', v('code'), num(1)], num(3)],
        ['===', ['cell', v('names'), num('POSITION')], ['op', 1]],
        ['===', ['cell', v('names'), num('POSITION')], num(3)],
        ['!', ['cell', v('table'), num(2)]],
        ['in', num(2), v('table')],
      ]);
      const first = one.steps[0].stretches[0].reads;
      const table = objectOf(7201, 'Array');
      const values = [['limit', 7], ['code', program], ['names', objectOf(7202, 'object')], ['7202.POSITION', 3]]; // prettier-ignore
      for (const [place, value] of [...values, ['table', table]]) first.set(place, value);
      const handler = all.flatMap(({ s }) => [...s.reads.values()]).find((value) => one.isHandler?.(value));
      first.set('7201.2', below(3) ? (handler ?? 1) : 1);
      if (below(2)) for (const run of one.runs) run.constants.add('limit');
      for (const { s } of all) if (!below(3)) s.conditions.push([asked, true]);
      const write = { f: num(1), v: 1, since: 0 };
      if (!below(4)) some().effects.push({ ...write, place: '7202.POSITION', target: [v('names'), num('POSITION')] });
      if (!below(4)) some().effects.push({ ...write, place: '7201.5', target: [v('table'), num(5)] });
      if (!below(6)) some().effects.push({ ...write, place: 'limit', target: null });
    },
    // A handler with a loop that goes on over the program, and sometimes with two of them
    () => {
      const kind = pick(kinds);
      const [count, isByProgram] = [['var', 'rounds'], !below(2)];
      const names = ['loop', ...(below(2) ? ['second'] : [])];
      for (const step of one.steps) {
        if (step.kind !== kind || step.stretches.length > 1) continue;
        const [whole] = step.stretches;
        const rounds = isByProgram ? 2 : below(4);
        const base = { path: '', next: null, here: null, aliases: [], known: new Map(), aside: [], calls: [] };
        const round = (at, n, ends, isLast) => {
          const f = isByProgram ? ['<', count, num(rounds)] : ['<', count, ['at', 0]];
          const reads = new Map([['rounds', n]]);
          if (!isByProgram && program instanceof Ref) reads.set(`${program.id}.${step.pc + 2}`, rounds);
          const effects = [{ place: 'rounds', target: null, f: ['+', count, num(1)], v: n + 1, since: 0 }];
          if (below(3)) effects.push({ place: `6001.${n}`, target: [v('list'), count], f: count, v: n, since: 0 });
          const here = ['here', below(9) ? 0 : 1];
          const counter = { from: step.pc + 2, to: step.pc + 2 };
          const path = isLast ? 'out' : pick(['in', 'in', 'in2']);
          const more = isLast ? { ...ends, effects: [] } : { ends, effects };
          return { ...base, at, path, conditions: [[f, !isLast]], reads, here, counter, ...more };
        };
        const stretches = [{ ...whole, next: null, ends: names[0], here: ['here', 2] }];
        stretches[0].effects = [...whole.effects, { place: 'rounds', target: null, f: num(0), v: 0, since: 0 }];
        names.forEach((at, k) => {
          for (let n = 0; n < rounds; n++) stretches.push(round(at, n, at));
          const isEnd = k === names.length - 1;
          stretches.push(
            round(at, rounds, isEnd ? { ends: whole.ends, next: whole.next } : { ends: names[k + 1] }, true),
          );
        });
        step.stretches = stretches;
      }
    },
    // A built-in function that moved what a list held when it began
    () => {
      const { s } = pick(all);
      const id = pick([6001, 7101, 5]);
      s.began = new Map([[`${id}.length`, below(4)], [`${id}.0`, 9], [`${id}.2`, below(2) ? 8 : undefined]]); // prettier-ignore
      s.reads.set(`${id}.${below(5)}`, 4);
      if (!below(2)) some().reads.set(`${id}.length`, below(5));
    },
  ];
  const inner = one.runs.filter((run) => run.parent);
  const stretchesOf = (run) => all.filter(({ step }) => step.run === run.index).map(({ s }) => s);
  // What a run was called with is in its memory, or in another one's.
  const CHANGES_OF_RUNS = [
    () => (pick(one.runs).entry = pick(one.runs).entry),
    // Two programs, which the script makes at one place or at two
    () => {
      pick(one.runs).program = 7301;
      one.literalOf = below(2) ? () => 'here' : (id) => (id === 7301 ? 'here' : undefined);
    },
    // Another instruction called it, or one whose trace ended there.
    () => {
      const [run, other] = [pick(inner), pick(inner)];
      if (other.parent.run >= run.index) return;
      run.parent = { ...other.parent, callee: below(2) ? run.parent.callee : other.parent.callee };
      if (!below(3)) run.parent.nth = 99;
      if (below(2)) run.parent.through = { name: 'apply', at: below(2) };
    },
    // A list or an object that it was given, and that it reads or not
    () => {
      const run = pick(inner);
      const given = objectOf(8101 + below(2), pick(['Array', 'object']));
      run.values = below(2) ? [given, 1] : [run.values?.[0], given];
      const own = stretchesOf(run);
      if (!own.length) return;
      const place = `${given.id}.${pick(['length', '0', 'x'])}`;
      const v = pick([0, undefined, 5, given, run.values[0]]);
      pick(all).s.reads.set('given', given);
      if (below(4)) pick(own).reads.set(place, v);
      if (!below(3)) pick(all).s.effects.push({ place, target: null, f: num(1), v: 1, since: 0 });
      if (!below(3)) one.began = new Map([...(one.began ?? []), [place, pick(['own', 'worked out', null])]]);
      if (!below(3)) pick(own).reads.set('self', run.values[0]);
    },
    // A function that it was, made once more or by another instruction
    () => {
      const { callee } = pick(inner).parent;
      if (callee instanceof Ref)
        pick(all).s.effects.push({ place: 'made', target: null, f: num(1), v: callee, since: 0 });
      if (callee instanceof Ref && below(2)) pick(inner).parent.callee = callee;
    },
    () => pick(one.runs).scopes.set(pick(['made', 'rounds', 'other']), below(2)),
    // Objects that several runs read
    () => pick(all).s.reads.set(`${8101 + below(2)}.${below(2)}`, objectOf(8101 + below(2), 'object')),
  ];
  for (let left = 1 + below(5); left; left--) pick(CHANGES)();
  for (let left = below(4); left; left--) pick(CHANGES_OF_PLACES)();
  if (inner.length) for (let left = below(6); left; left--) pick(CHANGES_OF_RUNS)();
  return one;
}

/** The same lift with other values in some places, as with another input */
export function withOther(lifted, below) {
  const change = (reads) => new Map([...reads].map(([place, x]) => [place, typeof x === 'number' && !below(6) ? x + 1 : x])); // prettier-ignore
  const steps = lifted.steps.map((step) => ({
    ...step,
    stretches: step.stretches.map((s) => ({ ...s, reads: change(s.reads) })),
  }));
  const now = new Map(lifted.steps.map((step, n) => [step, steps[n]]));
  const runs = lifted.runs.map((r) => (r.parent ? { ...r, parent: { ...r.parent, step: now.get(r.parent.step) } } : r));
  return { ...lifted, steps, runs };
}
