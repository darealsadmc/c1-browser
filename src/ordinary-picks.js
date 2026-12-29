// Whether the pieces of code that numbers pick have to do with one another. An instruction of a VM works on what others
// left in the registers or on the stack, or it says where to go on. A list of templates, renderers or loaders looks the
// same from outside, but each piece only takes its own entry, and the loop puts the results together: `out = out + …`
// is there for every number alike.
import { text, walk } from './formula.js';

const MOST_PARTS = 2000; // Of the formulas of one stretch. What is larger is taken for an instruction of its own
const HIDDEN = new Set(['given', 'new', 'guest', 'threw']); // Where a value came from is not known

/** Whether at most one number does something of its own with what lies in memory, or with the way that is taken. */
export function isApart({ steps, dispatch }) {
  const uses = new Map(); // Opcode -> what it does with things that steps left, and where it goes on
  const left = leftBy(steps, dispatch);
  for (const { kind, stretches } of steps) {
    if (stretches.some(({ effects }) => effects.some(({ f }) => !f))) continue; // Behind the last formulas
    if (!uses.has(kind)) uses.set(kind, new Set());
    for (const stretch of stretches) usesOf(stretch, left, uses.get(kind));
  }
  const all = [...uses.values()];
  if (all.length < 3) return false;
  const [first, ...others] = all;
  const ofLoop = new Set([...first].filter((use) => others.every((those) => those.has(use))));
  return all.filter((those) => [...those].some((use) => !ofLoop.has(use))).length < 2;
}

// What a step can find that another one left: { has(name), nameOf(place) }. The registers of a function belong to it
// only if the function goes on from one step to the next, as the one with the loop does. Those of a picked function are
// its own, and have another name in each.
function leftBy(steps, dispatch) {
  const written = new Set();
  const staying = new Set([`f${dispatch?.code}`]);
  for (const { stretches } of steps)
    for (const { at, effects, conditions } of stretches) {
      for (const { target, place } of effects) written.add(target ? text(target[0]) : place);
      if (at !== 'start') continue;
      for (const f of [...effects.map((e) => e.f), ...conditions.map(([asked]) => asked)])
        for (const g of f ? walk(f) : []) if (g[0] === 'var' && isRegister(g[1])) staying.add(frameOf(g[1]));
    }
  const isOwn = (name) => isRegister(name) && !staying.has(frameOf(name));
  return { has: (name) => written.has(name) && !isOwn(name), nameOf: (place) => (isOwn(place) ? 'own' : place) };
}
const isRegister = (name) => /^f\d+\./.test(name);
const frameOf = (name) => name.slice(0, name.indexOf('.'));

// Each use is the calculation around the thing, without what else goes into it: `out + …`.
function usesOf({ effects, conditions, calls, next }, left, uses) {
  const todo = [
    ...effects.map(({ target, place, f }) => [
      f,
      `${target ? target.map((t) => text(t)).join('.') : left.nameOf(place)} = `,
    ]),
    ...effects.flatMap(({ target }) => (target ? [[target[1], 'at ']] : [])),
    ...conditions.map(([f]) => [f, 'if ']),
    ...calls.map(({ f }) => [f, 'call ', true]),
  ];
  if (next) uses.add(`to ${text(next)}`);
  for (let most = MOST_PARTS; todo.length; most--) {
    const [f, around, isCall] = todo.pop();
    if (!most) return void uses.add(`large ${around}`);
    const [op, ...args] = f;
    const isLeft = op === 'var' ? left.has(args[0]) : op === 'cell' && left.has(text(args[0]));
    // A call can change what it is given, and the recording does not say it.
    if (isLeft || HIDDEN.has(op) || (isCall && op === 'object')) uses.add(`${around}${text(f)}`);
    args.forEach((arg, n) => {
      if (!Array.isArray(arg)) return;
      const beside = args.filter((other, k) => k !== n && (!Array.isArray(other) || other[0] === 'num'));
      const plain = beside.map((other) => (Array.isArray(other) ? text(other) : String(other)));
      todo.push([arg, `${around}${op}${n}(${plain}) `, isCall]);
    });
  }
}
