// Asks the links who wrote what the function `read` reads last, and holds it against what is true.
import { Links, MAYBE, NOBODY, READ, WRITE } from '../src/links.js';
import { codesOf, isSame, Ref, Shadow, stepsOf } from '../src/shadow.js';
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
      const touch = { isWrite, isScope, cell, v: isWrite ? f.acc.v : undefined };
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
