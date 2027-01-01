// Who wrote what a script reads, told by a walk that knows nothing of core/src/walk/who_put.rs: every read and write of
// a field as V8 ran it, and lists whose entries are moved by the methods of JavaScript itself.
import { isSame, OTHER, Ref, Shadow, stepsOf } from '../src/shadow.js';

/** A value as `c1-compare put` takes and gives it */
export function written(v) {
  if (v instanceof Ref) return v.what === 'text' ? { cut: v.id } : { object: v.id };
  if (v === undefined) return { u: 0 };
  if (v === OTHER || typeof v === 'symbol' || typeof v === 'bigint') return { x: 0 };
  return typeof v === 'number' ? { n: Object.is(v, -0) ? '-0' : String(v) } : v;
}
const MOVES = /^(push|pop|shift|unshift|splice|reverse|sort)$/;
const IS_GET = /^Get(Named|Keyed|EnumeratedKeyed)Property$/;
const IS_PUT = /^(Set(Named|Keyed)Property|Define(Named|Keyed)OwnProperty(InLiteral)?|StaInArrayLiteral)$/;

// What each bytecode does to fields and lists, in the order in which that was over:
//   { does: 'read' | 'write', object, key, v, code, step }   `v` of a read is what V8 gave
//   { does: 'move', name, list, before, values, gave, code, step }   `before`: how long the list was, if that is known
function seenIn(records) {
  const all = [];
  const waiting = new Map(); // Frame -> what is over when it goes on
  const held = (f, register) => f.regs.get(register)?.node.v;
  const shadow = new Shadow(records, {
    caught: (f) => waiting.delete(f.id),
    at(_, f, { name, operands }) {
      const over = waiting.get(f.id);
      waiting.delete(f.id);
      // A getter or a comparator ran in between.
      const isOver = { step: shadow.steps - 1, [over?.does === 'read' ? 'v' : 'gave']: f.acc.v };
      if (over && f.regs) all.push({ ...over, ...isOver });
      const about = { code: f.code.number, step: shadow.steps };
      if (name.startsWith('CallProperty')) {
        const [callee, receiver, ...more] = operands;
        const [target, list] = [held(f, callee), held(f, receiver)];
        const isMove = target?.what === 'native' && MOVES.test(target.about);
        if (!isMove || list?.what !== 'Array') return;
        const first = Number(receiver.slice(1));
        const given =
          name === 'CallProperty'
            ? Array.from({ length: more[0] - 1 }, (_, n) => `${receiver[0]}${first + 1 + n}`)
            : more.slice(0, Number(name.at(-1)));
        const values = given.map((register) => held(f, register));
        const before = shadow.lengthOf(list);
        waiting.set(f.id, { does: 'move', name: target.about, list: list.id, before, values, code: f.code.number });
        return;
      }
      const [isGet, isPut] = [IS_GET.test(name), IS_PUT.test(name)];
      if (!isGet && !isPut) return;
      const object = held(f, operands[0]);
      if (!(object instanceof Ref) || object.what === 'text') return;
      const inRegister = () => (isPut ? held(f, operands[1]) : f.acc.v);
      const key = name.includes('Named') ? f.code.constants[operands[1]] : inRegister();
      if (key instanceof Ref || typeof key === 'symbol') return;
      const touch = { object: object.id, key: String(key), ...about };
      if (isPut) all.push({ does: 'write', ...touch, v: f.acc.v });
      else waiting.set(f.id, { does: 'read', ...touch });
    },
  });
  shadow.run(stepsOf(records));
  return all;
}

// Lists as JavaScript has them, but each entry is { code, v }: who put it there, and what. The methods that move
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
  move({ name, list, before, values, code, gave }) {
    const { entries, bag } = this.#get(list);
    if (before !== undefined) entries.length = before;
    if (name === 'sort') {
      bag.push(...entries.splice(0).filter(Boolean));
      return;
    }
    // Who took an entry away is who made it undefined. The real length is set before the next move.
    if (name === 'pop' && entries.length) {
      entries[entries.length - 1] = { code, v: undefined };
      return;
    }
    const isSplice = name === 'splice';
    const more = (isSplice ? values.slice(2) : values).map((v) => ({ code, v }));
    const gone = isSplice ? entries.splice(...values.slice(0, 2), ...more) : entries[name](...more);
    if (isSplice && gave instanceof Ref) this.#of.set(gave.id, { entries: gone, bag: [] });
  }
  /** Whether what was read at `key` can come from `code`, who has to have put `v` there. */
  isRight(id, key, code, v) {
    const { entries, bag } = this.#get(id);
    const found = entries[key] ? [entries[key]] : bag.filter((one) => sameOrUnknown(one.v, v));
    if (!found.length) return code === null;
    return found.some((one) => one.code === code && sameOrUnknown(one.v, v));
  }
}
const isUnknown = (v) => typeof v === 'symbol' || typeof v === 'bigint';
const sameOrUnknown = (a, b) =>
  isUnknown(a) || isUnknown(b) || isSame(a, b) || (a instanceof Ref && b instanceof Ref && a.id === b.id);
const isWritten = (v, as) => JSON.stringify(written(v)) === JSON.stringify(as);

export class Judge {
  #seen;
  constructor(records) {
    this.#seen = seenIn(records);
  }
  /** Every read of a field: { object, key, v, code, step } */
  get reads() {
    return this.#seen.filter((one) => one.does === 'read');
  }
  /**
   * Holds answers against what was written there last: { right, moved, wrong, lost }. Of one field they stand in the
   * order of their steps, each { object, key, from, to, v, answer }: V8 gave `v`, as written() has it, in one of these
   * steps. An answer is as Rust gives it, or null where it says that there was no such read: `lost` if there was.
   * `moved`: the length of a list that V8 changed by itself, which no write tells of.
   */
  hold(answers) {
    const found = { right: 0, moved: 0, wrong: [], lost: [] };
    const open = Map.groupBy(answers, ({ object, key }) => `${object}.${key}`);
    const [lists, wasMoved] = [new Lists(), new Set()];
    const wrote = new Map(); // Field -> the function that wrote it last
    const grew = new Map(); // List -> the functions that wrote entries, each of which can have made it longer
    for (const one of this.#seen) {
      if (one.does === 'move') {
        lists.move(one);
        wasMoved.add(one.list);
        continue;
      }
      const { object, key, v, code, step } = one;
      const field = `${object}.${key}`;
      const isEntry = /^(\d+|length)$/.test(key);
      if (one.does === 'write') {
        wrote.set(field, code);
        if (isEntry) lists.put(object, key, { code, v });
        if (isEntry && key !== 'length') grew.set(object, new Set(grew.get(object)).add(code));
        continue;
      }
      const waiting = open.get(field) ?? [];
      const n = waiting.findIndex(({ from, to, v: as }) => step >= from && step <= to && isWritten(v, as));
      if (n < 0) continue;
      const [{ answer, about = '' }] = waiting.splice(n, 1);
      if (!answer) found.lost.push(`${field} at ${step} ${about}`);
      if (!answer?.isCertain) continue;
      const isMoved = isEntry && wasMoved.has(object);
      if (isMoved && key === 'length') found.moved++;
      else if (key === 'length' && grew.get(object)?.has(answer.code)) found.right++;
      else if (isMoved ? lists.isRight(object, key, answer.code, v) : answer.code === (wrote.get(field) ?? null))
        found.right++;
      else found.wrong.push(`${field} at ${step}: ${answer.code}, not ${wrote.get(field) ?? null} ${about}`);
    }
    for (const [field, all] of open)
      for (const { from, answer } of all)
        if (answer?.isCertain) found.wrong.push(`${field} from ${from} on: it was never read`);
    return found;
  }
}
