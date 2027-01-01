// Asks the links who wrote what the function `read` reads last, and holds it against what is true.
import { Links, MAYBE, NOBODY, READ, WRITE } from '../src/links.js';
import { codesOf, isSame, Ref, Shadow, stepsOf } from '../src/shadow.js';
import { StepCheck } from '../src/step-check.js';
import { WhoPut } from '../src/who-put.js';
import { run } from './hook.js';

/** 'right', 'uncertain', or who was named instead. */
export async function answerTo({ does, read, by, inside = 'read' }, options) {
  const source =
    inside === 'read' && !/function read|const read/.test(does)
      ? `(function () { ${does} function read() { return ${read}; } return read(); })()`
      : `(function () { ${does} return ${read}; })()`;
  const { records } = (await run(source, true, null, ['--steps'])).recording;
  const links = new Links(records, undefined, options).run();
  const codes = codesOf(records);
  const nameOf = (stretch) => codes.get(links.check.ways[links.check.way[stretch]].code).name;
  let last = null;
  for (let n = 0; n < links.events; n++) {
    const event = links.event(n);
    if (event.kind !== WRITE && nameOf(event.stretch) === inside) last = event;
  }
  if (!last) return 'no read';
  if (last.kind !== READ) return 'uncertain';
  const named = last.writer === NOBODY ? 'nobody' : nameOf(last.writer);
  return named === by ? 'right' : `named ${named}`;
}

// What each bytecode reads and writes, in the order in which they run: { isWrite, cell, v }, told by Shadow. `v` of a
// read is what V8 gave.
function touchesOf(records) {
  const all = [];
  const waiting = new Map(); // Frame -> the read whose value comes next
  const shadow = new Shadow(records, {
    at(step, f, i) {
      const { name, operands } = i;
      const read = waiting.get(f.id);
      if (read && f.regs) read.v = f.acc.v;
      waiting.delete(f.id);
      const isScope = /^(Lda|Sta)(Immutable)?(Current)?ContextSlot/.test(name);
      const isGet = /^Get(Named|Keyed|EnumeratedKeyed)Property$/.test(name);
      const isPut = /^(Set(Named|Keyed)Property|Define(Named|Keyed)OwnProperty(InLiteral)?|StaInArrayLiteral)$/.test(
        name,
      );
      if (!isScope && !isGet && !isPut) return;
      let cell;
      if (!isScope) {
        const object = f.regs.get(operands[0])?.node.v;
        if (!(object instanceof Ref) || object.what === 'text') return;
        const isNamed = name.includes('Named');
        const key = isNamed ? f.code.constants[operands[1]] : isPut ? f.regs.get(operands[1])?.node.v : f.acc.v;
        cell = key instanceof Ref || typeof key === 'symbol' ? null : `${object.id}.${String(key)}`;
      }
      const isWrite = isPut || (isScope && name.startsWith('Sta'));
      const touch = {
        isWrite,
        isScope,
        cell,
        v: isWrite ? f.acc.v : undefined,
        code: f.code.number,
        step: shadow.steps,
      };
      all.push(touch);
      if (!isWrite) waiting.set(f.id, touch);
    },
  });
  shadow.run(stepsOf(records));
  return all;
}

// Lists as JavaScript has them, but each entry is { stretch, v }: who put it there, and what. The methods that move
// entries are the real ones. Where sort() puts something is not known, so its entries are a bag.
class Lists {
  #of = new Map(); // Number of the list -> { entries, bag }
  #get(id) {
    if (!this.#of.has(id)) this.#of.set(id, { entries: [], bag: [] });
    return this.#of.get(id);
  }
  put(id, key, entry) {
    const { entries } = this.#get(id);
    if (key === 'length') entries.length = entry.v;
    else entries[key] = entry;
  }
  move({ name, list, before, values, stretch, gave }) {
    const { entries, bag } = this.#get(list);
    if (before !== undefined) entries.length = before;
    if (name === 'sort') {
      bag.push(...entries.splice(0).filter(Boolean));
      return;
    }
    // Who took an entry away is who made it undefined. The real length is set before the next move.
    if (name === 'pop' && entries.length) {
      entries[entries.length - 1] = { stretch, v: undefined };
      return;
    }
    const isSplice = name === 'splice';
    const more = (isSplice ? values?.slice(2) : values)?.map((v) => ({ stretch, v })) ?? [];
    const gone = isSplice ? entries.splice(...(values ?? []).slice(0, 2), ...more) : entries[name](...more);
    if (isSplice && gave instanceof Ref) this.#of.set(gave.id, { entries: gone, bag: [] });
  }
  /** Whether what was read at `key` can come from `writer`, who has to have put `v` there. */
  isRight(id, key, writer, v) {
    const { entries, bag } = this.#get(id);
    const found = entries[key] ? [entries[key]] : bag.filter((one) => sameOrUnknown(one.v, v));
    if (!found.length) return writer === NOBODY;
    return found.some((one) => one.stretch === writer && sameOrUnknown(one.v, v));
  }
}
const sameOrUnknown = (a, b) =>
  typeof a === 'symbol' || typeof b === 'symbol' || isSame(a, b) || (a instanceof Ref && a.id === b?.id);

/**
 * Holds the links against walks that know nothing of them: { certain, uncertain, moved, different }. For properties and
 * variables it is "this name of this object was written there last", for the entries of lists it is Lists. `moved`: how
 * many certain reads were of lists that V8 had moved. `different` are the certain reads where the two do not agree.
 */
export function heldAgainstShadow(records, options) {
  const links = new Links(records, undefined, options);
  const { eyes } = links.check;
  const numbers = []; // Of the events that a bytecode made
  const moves = []; // What V8 did to lists, each with the event that came next
  for (const name of ['touch', 'scope']) {
    const own = eyes[name];
    eyes[name] = (...all) => {
      const before = links.events;
      own(...all);
      if (links.events > before) numbers.push(before);
    };
  }
  const { resized } = eyes;
  eyes.resized = (name, list, before, given, f, values, since) => {
    resized(name, list, before, given, f, values, since);
    const { stretch, acc: gave } = f;
    if (list.what === 'Array') moves.push({ n: links.events, name, list: list.id, before, values, stretch, gave });
  };
  links.run();
  const touches = touchesOf(records);
  const found = { certain: 0, uncertain: 0, moved: 0, different: [], reasons: links.reasons };
  if (touches.length !== numbers.length)
    return { ...found, different: [`${numbers.length} events, not ${touches.length}`] };
  const wrote = new Map(); // Name -> { stretch, v } of the last write
  const lists = new Lists();
  const wasMoved = new Set();
  let next = 0;
  touches.forEach(({ isWrite, isScope, cell, v }, k) => {
    const n = numbers[k];
    for (; moves[next]?.n <= n; next++) {
      lists.move(moves[next]);
      wasMoved.add(moves[next].list);
    }
    const { kind, place, stretch, writer } = links.event(n);
    const name = isScope ? `scope ${place}` : cell;
    const [, list, key] = (!isScope && cell?.match(/^(\d+)\.(\d+|length)$/)) || [];
    if ((kind === WRITE) !== isWrite) found.different.push(`event ${n}: another kind`);
    if (isWrite) {
      if (name) wrote.set(name, { stretch, v });
      if (list) lists.put(Number(list), key, { stretch, v });
      return;
    }
    found[kind === MAYBE ? 'uncertain' : 'certain']++;
    if (kind === MAYBE) return;
    const isMoved = wasMoved.has(Number(list));
    if (isMoved) found.moved++;
    if (isMoved && key === 'length') return; // V8 writes it, and no walk but the one of the links says when
    const before = wrote.get(name);
    const isRight = isMoved
      ? lists.isRight(Number(list), key, writer, v)
      : writer === (before?.stretch ?? NOBODY) && (!before || sameOrUnknown(v, before.v));
    if (!isRight) found.different.push(`event ${n}: ${name} by ${writer}, not ${before?.stretch}`);
  });
  return found;
}

// What V8 did to lists, with the function that called for it as the writer, and the steps that had run by then.
function movesOf(records) {
  const moves = [];
  const eyes = {
    resized(name, { id, what }, before, given, { program, acc: gave }, values) {
      const { number: stretch } = program.code;
      if (what === 'Array') moves.push({ step: check.steps, name, list: id, before, values, stretch, gave });
    },
  };
  const check = new StepCheck(records, undefined, eyes);
  check.run();
  return moves;
}

/**
 * Holds WhoPut against Shadow: { certain, uncertain, notFound, moved, different }. Every question of `states` is asked.
 * The first read of the cell in the span that gave the value is looked for, and what was written there last before it.
 * `moved`: the length of a list that V8 changed, which is not compared.
 */
export function heldWhoPut(records, states) {
  const who = new WhoPut(records, states);
  const found = { certain: 0, uncertain: 0, notFound: 0, lost: [] };
  const certain = [];
  for (const { cell, step, v } of who.questions) {
    const answer = who.of(cell, step, v);
    found[answer ? (answer.isCertain ? 'certain' : 'uncertain') : 'notFound']++;
    if (!answer) found.lost.push(`${cell} at ${step}`);
    if (!answer?.isCertain) continue;
    const from = step > 0 ? states.step(step - 1).at : 0;
    certain.push({ cell, from, step, v, code: answer.code?.number ?? null });
  }
  return { ...found, ...heldCertain(records, certain) };
}
/**
 * The same for answers of anybody, those of one cell in the order of their steps: [{ cell, from, step, v, code }].
 * `from`: the step of V8 from which on its read is looked for. Only what bytecodes wrote is known here.
 */
export function heldCertain(records, certain) {
  const found = { moved: 0, different: [] };
  const open = new Map(); // Cell -> the answers whose read is still to come
  for (const { cell, code, ...one } of certain) {
    if (!open.has(cell)) open.set(cell, []);
    open.get(cell).push({ ...one, code: code ?? NOBODY });
  }
  const moves = movesOf(records);
  const lists = new Lists();
  const wasMoved = new Set();
  const wrote = new Map(); // Cell -> function
  const grew = new Map(); // List -> the functions that wrote entries, each of which can have made it longer
  let next = 0;
  for (const { isWrite, cell, v, code, step } of touchesOf(records)) {
    for (; moves[next]?.step <= step; next++) {
      lists.move(moves[next]);
      wasMoved.add(moves[next].list);
    }
    const [, list, key] = cell?.match(/^(\d+)\.(\d+|length)$/) ?? [];
    if (isWrite) {
      if (cell) wrote.set(cell, code);
      if (list) lists.put(Number(list), key, { stretch: code, v });
      if (list && key !== 'length') grew.set(list, new Set(grew.get(list)).add(code));
      continue;
    }
    const [asked] = open.get(cell) ?? [];
    if (!asked || step < asked.from || !sameOrUnknown(v, asked.v)) continue;
    open.get(cell).shift();
    const isMoved = wasMoved.has(Number(list));
    if (isMoved && key === 'length') found.moved++;
    else if (key === 'length' && grew.get(list)?.has(asked.code)) continue;
    else if (isMoved ? !lists.isRight(Number(list), key, asked.code, v) : asked.code !== (wrote.get(cell) ?? NOBODY))
      found.different.push(`${cell} at ${asked.step}: ${asked.code}, not ${wrote.get(cell)}`);
  }
  for (const [cell, all] of open) for (const { step } of all) found.different.push(`${cell} at ${step}: never read`);
  return found;
}
