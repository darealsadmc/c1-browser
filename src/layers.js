// The calculations behind a value, a few at a time: the last ones first, and for whatever is not shown the number to
// ask
// with and how much stands behind it. Each has the step of V8 in which it ran, so it can be found in the trace.
// Nothing
// is folded or left out in silence.
import { neededBy } from './extract.js';

const OWN = { neg: '-', not: '~', '!': '!', bool: '!!', number: '+', f64: '+', typeof: 'typeof ' };

/** Line -> its name: the step, with a letter where one step did several. */
export function numbered(lines) {
  const names = new Map();
  const seen = new Map();
  for (const line of lines) {
    const n = seen.get(line.step) ?? 0;
    seen.set(line.step, n + 1);
    names.set(line, n ? `${line.step}.${n + 1}` : String(line.step));
  }
  return names;
}

/** One calculation in the words of JavaScript, where `of` gives the text of an argument. */
export function said({ op, name, args, isSpread, isList, kind }, of) {
  const all = args.map((a, n) => (isSpread && n === args.length - 1 ? `...${of(a)}` : of(a)));
  const [first, second, third] = all;
  if (op === 'store') return `${first}[${second}] = ${third}`;
  if (op === 'item') return `${first}[${second}]`;
  if (op === 'method') return `${first}.${name}(${all.slice(1).join(', ')})`;
  if (op === 'function') return `${name}(${all.join(', ')})`;
  if (op === 'new') return `new ${name}(${all.join(', ')})`;
  if (op === 'spread') return `[...${first}]`;
  if (op === 'list') return kind ? `a new list of ${kind}` : isList ? 'a list' : 'an object';
  if (op === 'imul') return `Math.imul(${all.join(', ')})`;
  if (op in OWN) return `${OWN[op]}${first}`;
  if (all.length === 2) return `${first} ${op} ${second}`;
  return `${op}(${all.join(', ')})`; // String, encode, and the types of numbers such as i32 and u8
}

/**
 * The calculations that made the value of one step, or of the whole when `step` is not given:
 * { shown: [{ line, name }], open: [{ line, name, behind, inputs }], behind, names }.
 * `shown` stands in the order in which it ran.
 */
export function layerOf({ lines, result }, { step, limit = 30 } = {}) {
  const names = numbered(lines);
  const target = step === undefined ? result.s : lines.find((l) => names.get(l) === step);
  if (step !== undefined && !target) throw new Error(`No calculation of this value has the step ${step}`);
  if (!target || target.op === 'input') return { shown: [], open: [], behind: 0, names };
  const all = neededBy(lines, { s: target });
  // What happened to an object belongs to it, so it is shown before anything further back.
  // Views of the same bytes change with each other.
  const bytesOf = (line) => line.memory ?? line;
  const allChanges = Map.groupBy(all.filter((l) => l.effect), (l) => bytesOf(l.args[0].s)); // prettier-ignore
  const changesOf = (line) => allChanges.get(bytesOf(line)) ?? [];
  const chosen = new Set();
  let edge = [target];
  while (edge.length && chosen.size < limit) {
    const next = [];
    for (const line of edge) {
      if (chosen.size >= limit) break;
      if (chosen.has(line)) continue;
      chosen.add(line);
      next.push(...changesOf(line).toReversed(), ...line.args.map((a) => a.s));
    }
    edge = next.filter((l) => l && l.op !== 'input' && !chosen.has(l));
  }
  const shown = all.filter((l) => chosen.has(l));
  const wanted = shown.flatMap((l) => [...changesOf(l), ...l.args.map((a) => a.s)]);
  const open = [...new Set(wanted)].filter((l) => l && l.op !== 'input' && !chosen.has(l));
  return {
    shown: shown.map((line) => ({ line, name: names.get(line) })),
    open: open.map((line) => {
      const back = neededBy(lines, { s: line });
      const inputs = new Set(back.flatMap((l) => l.args.map((a) => a.s)).filter((s) => s?.op === 'input'));
      return { line, name: names.get(line), behind: back.length, inputs: [...inputs] };
    }),
    behind: all.length,
    names,
  };
}
