// Lifts that no VM gave: those of small VMs with random changes in them, such as a key that moves on at each step, a
// count of a loop that pauses, ways that look the same, and values that no formula predicts.
import { num } from '../src/flow.js';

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
    aside: [...s.aside],
    known: new Map(s.known),
    counter: { ...s.counter },
  });
  return {
    dispatch: { ...lifted.dispatch },
    runs: lifted.runs.map((run) => ({ ...run, outputs: new Map(run.outputs), constants: new Set(run.constants) })),
    steps: lifted.steps.map((step) => {
      const { kind, opcode, pc, next, run, stretches } = step;
      return { kind, opcode, pc, next, run, stretches: stretches.map(ofStretch) };
    }),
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
      ]);
      let held = 1;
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
        if (!below(3)) s.effects.push({ place: '5.length', target: [list, LENGTH], f: ['+', length, num(-1)], v: 3 });
        if (!below(4)) s.effects.push({ place: '6.length', target: [list, LENGTH], f: length, v: 3, low: below(2) });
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
    () => some().aside.push([pick([...all.flatMap(({ s }) => [...s.reads.keys()])]), below(9)]),
  ];
  for (let left = 1 + below(5); left; left--) pick(CHANGES)();
  return one;
}
