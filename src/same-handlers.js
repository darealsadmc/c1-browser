// Which handler of one VM is which handler of another version of it. Sites number their opcodes anew with every build,
// but what a handler does stays the same, and explain.js has that as formulas. Runs in the C1 page as well.
import { isExplained } from './explain.js';

const FEWEST = 5; // Handlers two versions of one VM have in common at least
const SHARE = 0.7; // and their part of the smaller one

// Names of places and objects say where the interpreter keeps something, and another build has it elsewhere. Operands
// are named in the order they were met. All of them become numbers here, in the order of the formulas.
const RENAMED = new Set(['var', 'object', 'operand']);
class Numbers {
  #seen = new Map();
  places = [];
  of(kind, name) {
    const key = `${kind} ${name}`;
    if (!this.#seen.has(key)) {
      const n = [...this.#seen.keys()].filter((k) => k.startsWith(`${kind} `)).length;
      this.#seen.set(key, n);
      if (kind !== 'operand') this.places.push(key);
    }
    return this.#seen.get(key);
  }
}
function plain(x, numbers) {
  if (Array.isArray(x)) {
    if (RENAMED.has(x[0]) && x.length === 2) return [x[0], numbers.of(x[0], String(x[1]))];
    return x.map((y) => plain(y, numbers));
  }
  if (x === null || ['string', 'number', 'boolean'].includes(typeof x)) return Object.is(x, -0) ? '-0' : x;
  if (typeof x === 'object') return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, plain(v, numbers)]));
  return `${typeof x} ${String(x)}`;
}
const wayOf = (w, numbers) =>
  JSON.stringify(
    plain(
      [
        w.at === 'start' ? 0 : 1,
        [...w.chosen, ...w.conditions, ...w.assumes],
        w.calls.map((c) => c.f),
        w.effects.map((e) => [e.target ? ['cell', ...e.target] : ['var', e.place], e.f]),
        w.next ?? null,
        w.ends ?? null,
      ],
      numbers,
    ),
  );

/** The interpreter a trace shows: { text, start }, the text of its script and where its function begins in there. */
export function interpreterOf({ records, lifted }) {
  const code = [...lifted.codes.values()].find((c) => c.number === lifted.dispatch.code);
  const isIts = (r) => r.kind === 'ScriptCompiled' && (r.fields.script ?? code?.script) === code?.script;
  const text = records.find(isIts)?.fields.source;
  return code && typeof text === 'string' ? { text, start: code.start } : undefined;
}

/** `table` is what opcodeTable() gives. opcode -> { does, places }, only for handlers that are explained. */
export function shapesOf(table) {
  const shapes = {};
  for (const { opcode, ways, explained } of table) {
    if (!explained || !ways.length || !ways.every(isExplained)) continue;
    // The ways stand in the order they ran, which is another one each time.
    const sorted = ways.map((w) => [wayOf(w, new Numbers()), w]).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const numbers = new Numbers();
    const does = sorted.map(([, w]) => wayOf(w, numbers)).join('\n');
    shapes[opcode] = { does, places: numbers.places };
  }
  return shapes;
}

const byDoing = (shapes) => Map.groupBy(Object.entries(shapes), ([, s]) => s.does);

// Where the new version keeps what the old one kept elsewhere, by what most handlers say. Only pairs that hold in
// both directions.
function movedPlaces(pairs) {
  const votes = new Map();
  for (const [a, b] of pairs) {
    a.places.forEach((from, n) => {
      const key = JSON.stringify([from, b.places[n]]);
      votes.set(key, (votes.get(key) ?? 0) + 1);
    });
  }
  const [there, back] = [new Map(), new Map()];
  for (const [key] of [...votes].sort((a, b) => b[1] - a[1])) {
    const [from, to] = JSON.parse(key);
    if (there.has(from) || back.has(to)) continue;
    there.set(from, to);
    back.set(to, from);
  }
  return there;
}

/**
 * Which opcode of `next` does what an opcode of `old` did.
 * Gives { isSame, common, handlers: opcode of `old` -> { opcode } or { why } }. `why` says what is missing when it is
 * not sure.
 */
export function matchHandlers(old, next) {
  const [before, after] = [byDoing(old), byDoing(next)];
  const common = [...before.keys()].filter((does) => after.has(does));
  const isSame = common.length >= FEWEST && common.length >= SHARE * Math.min(before.size, after.size);
  const alone = common.filter((does) => before.get(does).length === 1 && after.get(does).length === 1);
  const moved = movedPlaces(alone.map((does) => [before.get(does)[0][1], after.get(does)[0][1]]));
  const handlers = new Map();
  for (const [does, list] of before) {
    const those = after.get(does) ?? [];
    for (const [opcode, { places }] of list) {
      const [found] = those;
      const fits = found && places.every((p, n) => moved.get(p) === found[1].places[n]);
      let why;
      if (!isSame) why = 'the two are not versions of one VM';
      else if (!found) why = 'no handler here does the same';
      else if (list.length > 1 || those.length > 1) why = 'several handlers do the same';
      else if (!fits) why = 'it does the same with another part of the VM';
      handlers.set(opcode, why ? { why } : { opcode: found[0] });
    }
  }
  return { isSame, common: common.length, handlers };
}
