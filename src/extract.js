// The code that made one text or one field of it, as a small script that was run and gave what is in the recording.
// src/source-slice.js finds the calculations, src/reroll.js the loops, src/source-text.js the words for it.
import { runInNewContext } from 'node:vm';
import { reroll } from './reroll.js';
import { bytesOf, sliceOf } from './source-slice.js';
import { literal, writeSource } from './source-text.js';
import { namedAs } from './field-way.js';
import { placesOfFields } from './text-fields.js';

const MOST_MS = 5000;
const FOLDED = 16; // More entries than this stay a loop, or lines of their own

/**
 * null if no script handed out a text or bytes that `is` accepts, otherwise
 * { code, call, inputs: [{ name, reading, value, from }], text, to, isRight, isRolled, calculations, loops, others }.
 * `field` names one field of the text, as src/text-fields.js calls it. `sent` are the bytes, if they are known: then
 * they are also compared when only a part of them could be explained.
 */
export function extract(records, is, options = {}) {
  const part = cutOut(records, is, options);
  return part && writtenOut(part);
}

/** The lines behind it alone, in the order in which they ran, as src/layers.js wants them. */
export function cutOut(records, is, { thread, field, sent, limits, which } = {}) {
  const found = sliceOf(records, is, { thread, sent, limits, which });
  if (!found) return null;
  if (field === undefined) return { ...found, value: found.bytes ?? found.text, others: 0 };
  if (found.bytes) throw new Error('It was sent as bytes, which have no fields. Leave field out');
  return { ...found, ...partOf(found, field) };
}

/** Its code. This changes the lines, so whoever needs them as they were reads them first. */
export function writtenOut(part) {
  const found = part;
  const lines = fold(part.lines, part.result);
  const inputs = usedInputs(lines, part.result);
  const known = {
    inputs,
    text: found.text,
    bytes: found.bytes,
    steps: found.steps,
    size: found.size,
    used: new Set(found.lines.map((l) => l.step)).size, // Steps of V8 that are in it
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
    return { places: new Set(left.map((d) => d.place)).size, times: left.length, all: byPlace(left) };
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

/**
 * A file that runs by itself, in Node or in the console of a browser: the code, the recorded inputs and the recorded
 * result. It ends with an error when the two are not the same. `notes` are lines of C1's own that stand on top.
 */
export function asFile({ code, call, value }, notes) {
  const bytes = bytesOf(value);
  const hex = bytes && Buffer.from(bytes).toString('hex');
  const recorded = bytes ? JSON.stringify(hex) : literal(String(value));
  const spelled = bytes
    ? "Array.from(new Uint8Array(ArrayBuffer.isView(got) ? got.buffer : got, got.byteOffset ?? 0, got.byteLength), (b) => b.toString(16).padStart(2, '0')).join('')" // prettier-ignore
    : 'String(got)';
  return [
    ...notes.map((n) => `// ${n}`),
    code,
    '',
    '// The inputs and the result as they were recorded.',
    `const got = ${call};`,
    `const recorded = ${recorded};${bytes ? ' // Bytes in hexadecimal digits' : ''}`,
    `const text = ${spelled};`,
    'if (text !== recorded) throw new Error(`Not what was recorded: ${text}`);',
    "console.log('The same as in the recording:', text);",
    '',
  ].join('\n');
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
    const got = runInNewContext(`${written.code}\n${call}`, { TextEncoder }, { timeout: MOST_MS });
    return { ...out, got, ...compared(got, value) };
  } catch (e) {
    return { ...out, isRight: false, why: `It ends with a ${e.name}` };
  }
}

function compared(got, value) {
  const wanted = bytesOf(value);
  if (!wanted) {
    const text = String(got);
    return text === String(value) ? { isRight: true } : { isRight: false, why: 'It gives another text', got: text };
  }
  const bytes = bytesOf(got);
  if (bytes?.length !== wanted.length) return { isRight: false, why: 'It gives another number of bytes' };
  const wrong = [...wanted.keys()].filter((n) => bytes[n] !== wanted[n]);
  if (!wrong.length) return { isRight: true };
  return { isRight: false, why: `${wrong.length} of ${wanted.length} bytes are others, the first at ${wrong[0]}` };
}

// Decisions of one place in the code are told together.
function byPlace(decisions) {
  return [...Map.groupBy(decisions, (d) => d.place)].map(([place, all]) => ({
    script: all[0].script,
    function: all[0].name,
    function_at: all[0].start,
    offset: Number(place.split(':')[1]),
    times: all.length,
    yes: all.filter((d) => d.answer).length,
    first_step: Math.floor(all[0].time),
    made_of: [...new Set(all.flatMap((d) => d.made_of))],
  }));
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
  const place = namedAs(placesOfFields(found.text), field)[0];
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
  const memory = new Set([result.s.memory].filter(Boolean)); // Bytes that several objects show
  const out = [];
  for (let n = lines.indexOf(result.s); n >= 0; n--) {
    const line = lines[n];
    const isChange = line.effect && (needed.has(line.args[0].s) || memory.has(line.args[0].s?.memory));
    if (!needed.has(line) && !isChange) continue;
    out.push(line);
    // Its bytes count from here on: another view of them can have written before its own maker is reached.
    for (const { s } of [{ s: line }, ...line.args]) {
      if (!s || s.op === 'input') continue;
      needed.add(s);
      if (s.memory) memory.add(s.memory);
    }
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
