// The code that made one text or one field of it, as a small script that was run and gave what is in the recording.
// src/source-slice.js finds the calculations, src/reroll.js the loops, src/source-text.js the words for it.
import { runInNewContext } from 'node:vm';
import { reroll } from './reroll.js';
import { sliceOf } from './source-slice.js';
import { writeSource } from './source-text.js';
import { placesOfFields } from './text-fields.js';

const MOST_MS = 5000;
const FOLDED = 16; // More entries than this stay a loop, or lines of their own

/**
 * null if no script handed out a text that `is` accepts, otherwise
 * { code, call, inputs: [{ name, reading, value, from }], text, to, isRight, isRolled, calculations, loops, others }.
 * `field` names one field of the text, as src/text-fields.js calls it.
 */
export function extract(records, is, { thread, field } = {}) {
  const found = sliceOf(records, is, { thread });
  if (!found) return null;
  const part = field === undefined ? { ...found, value: found.text, others: 0 } : partOf(found, field);
  const lines = fold(part.lines, part.result);
  const inputs = usedInputs(lines, part.result);
  const known = {
    inputs,
    text: found.text,
    to: found.to,
    thread: found.thread,
    lost: found.lost,
    others: part.others,
    calculations: lines.length,
  };
  // Branches that an input decided, apart from those that a loop here asks as well.
  const open = (items) => {
    const kept = new Set(items.flatMap((i) => i.limit?.decisions ?? []));
    const left = found.decisions.filter((d) => !kept.has(d));
    return { places: new Set(left.map((d) => d.place)).size, times: left.length };
  };
  const before = new Map(lines.map((line) => [line, line.args]));
  const { items, results, inLoops } = reroll(lines, [part.result], part.limits);
  const rolled = tried({ items, inputs, result: results[0] }, part.value);
  if (rolled.isRight)
    return { ...known, ...rolled, isRolled: inLoops > 0, loops: loopsIn(items), decisions: open(items) };
  // Without loops it is longer, but every line is one that was checked.
  for (const [line, args] of before) line.args = args;
  return {
    ...known,
    ...tried({ items: lines, inputs, result: part.result }, part.value),
    isRolled: false,
    loops: [],
    decisions: open([]),
    whyLong: rolled.why,
  };
}

const loopsIn = (items) => items.filter((i) => i.loop).map((i) => ({ rounds: i.count, isFixed: !i.limit }));

// Writes it down, runs it with the recorded inputs and compares.
function tried(slice, value) {
  let written;
  try {
    written = writeSource(slice);
  } catch (e) {
    if (e.name !== 'Unwritable') throw e;
    return { why: e.message, isRight: false };
  }
  const given = slice.inputs.map((i) => ({ name: written.names.get(i), reading: i.name, value: i.v, from: i.from }));
  const values = given.map(({ name, value: v }) => `${name}: ${written.literal(v)}`);
  const call = `made(${values.length ? `{ ${values.join(', ')} }` : ''})`;
  const out = { code: written.code, call, given, value };
  try {
    const got = runInNewContext(`${written.code}\nString(${call})`, {}, { timeout: MOST_MS });
    return {
      ...out,
      isRight: got === String(value),
      ...(got !== String(value) && { why: 'It gives another text', got }),
    };
  } catch (e) {
    return { ...out, isRight: false, why: `It ends with a ${e.name}` };
  }
}

function usedInputs(lines, result) {
  const used = new Set();
  const see = (a) => a.s?.op === 'input' && used.add(a.s);
  for (const { args } of lines) args.forEach(see);
  see(result);
  return [...used];
}

// Only what one field needs. The field is found by its value, so another calculation with the same value could be
// meant:
// `others` counts them.
function partOf(found, field) {
  const place = placesOfFields(found.text).find((f) => f.name === field);
  if (!place) throw new Error(`The text has no field ${field}`);
  const whole = found.text.slice(place.from, place.to);
  const texts = new Set([whole, unescaped(whole)]);
  const isIt = (a) => a && !(a.s && typeof a.s.v === 'object') && texts.has(String('c' in a ? a.c : a.s.v));
  const { stores, joined } = uses(found);
  const named = stores.filter(({ args }) => String(args[1].c) === field.split('.').at(-1) && isIt(args[2]));
  const all = named.length ? named.map((l) => l.args[2]) : joined.filter(isIt);
  const different = [...new Map(all.map((a) => [a.s ?? a.c, a])).values()];
  if (!different.length)
    throw new Error(`No single calculation gave the value of ${field}; it was put together in another way`);
  const result = different.at(-1);
  return {
    lines: neededBy(found.lines, result),
    result,
    limits: found.limits,
    value: 'c' in result ? result.c : result.s.v,
    others: different.length - 1,
  };
}
const uses = ({ lines }) => ({
  stores: lines.filter((l) => l.op === 'store'),
  joined: lines.flatMap((l) => l.args),
});
function unescaped(text) {
  try {
    return JSON.parse(`"${text}"`);
  } catch {
    try {
      return decodeURIComponent(text.replaceAll('+', ' '));
    } catch {
      return text;
    }
  }
}

/** The lines behind one argument, with what was done to their objects until then. */
export function neededBy(lines, result) {
  if (!result.s || result.s.op === 'input') return [];
  const needed = new Set([result.s]);
  const out = [];
  for (let n = lines.indexOf(result.s); n >= 0; n--) {
    const line = lines[n];
    const isChange = line.effect && needed.has(line.args[0].s);
    if (!needed.has(line) && !isChange) continue;
    out.push(line);
    for (const { s } of line.args) if (s && s.op !== 'input') needed.add(s);
  }
  return out.reverse();
}

// `const o = {}; o.a = x;` becomes `const o = { a: x };`, where nothing else happens to the object in between.
export function fold(lines, result) {
  const place = new Map();
  const drop = new Set();
  const uses = new Map();
  lines.forEach((line, n) => {
    for (const { s } of line.args) if (s?.op === 'list') uses.set(s, [...(uses.get(s) ?? []), n]);
  });
  for (const [list, all] of uses) {
    if (list.kind) continue;
    const end = all.findIndex((n) => !isEntry(lines[n], list));
    const mine = all.slice(0, end < 0 ? all.length : end);
    if (!mine.length || mine.length > FOLDED || new Set(mine.map((n) => String(lines[n].args[1].c))).size < mine.length)
      continue;
    list.entries = mine.map((n) => String(lines[n].args[1].c));
    list.args = mine.map((n) => lines[n].args[2]);
    mine.forEach((n) => drop.add(n));
    place.set(mine.at(-1), list);
    drop.add(lines.indexOf(list));
  }
  const out = lines.flatMap((line, n) =>
    place.has(n) ? [Object.assign(place.get(n), { time: line.time })] : drop.has(n) ? [] : [line],
  );
  return withoutUnused(out.map(spread(out)), result);
}
// `f(...[x])` becomes `f(x)`, where the list is only there to be spread.
function spread(lines) {
  const changed = new Set(lines.filter((l) => l.effect).map((l) => l.args[0].s));
  return (line) => {
    const list = line.isSpread && line.args.at(-1).s;
    if (!list || list.op !== 'list' || !list.isList || changed.has(list)) return line;
    const values = list.v.map((_, n) => {
      const at = (list.entries ?? []).indexOf(String(n));
      return at < 0 ? { c: list.first[n] } : list.args[at];
    });
    if (values.some((a) => 'c' in a && (typeof a.c === 'object' || a.c === undefined))) return line;
    return Object.assign(line, { args: [...line.args.slice(0, -1), ...values], isSpread: false });
  };
}
function withoutUnused(lines, result) {
  const used = new Set([result.s, ...lines.flatMap((l) => l.args.map((a) => a.s))]);
  return lines.filter((l) => l.op !== 'list' || used.has(l));
}
const isEntry = ({ op, args }, list) => op === 'store' && args[0].s === list && 'c' in args[1] && args[2].s !== list;
