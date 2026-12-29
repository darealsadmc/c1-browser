// What a script read most, by number: when no VM was found, this is where its program would have to be.
import { lateCode } from './late-code.js';
import { LOOKED } from './lift.js';
import { isText, Ref, Shadow, stepsOf } from './shadow.js';
import { isCalling, isReading, StepCheck } from './step-check.js';

const MOST = 3; // That are named
const FEW = 100; // Reads that say nothing
const TAKES = /^(charCodeAt|codePointAt|charAt|at|slice|substring|substr)$/; // A piece of a text, by its number
const LISTS = /^(Array|text|typed)$/;

const isList = (v) => typeof v === 'string' || (v instanceof Ref && LISTS.test(v.what));
// { text, at } of a built-in function that takes a piece out of a text: `text.slice(n, n + 2)`, also as
// `slice.call(text, n, n + 2)`. Nothing for any other one.
function pieceOf(name, [self, first, second]) {
  const isBorrowed = name === 'call' && self instanceof Ref;
  const [method, text, at = 0] = isBorrowed ? [self.about, first, second] : [name, self, first];
  return TAKES.test(method) && isText(text) ? { text, at } : null;
}

class Things {
  #all = new Map();
  /** Gives { thing, key }, for forget(), or null if this is no read by number. */
  add(v, key) {
    if (!isList(v) || !Number.isInteger(key)) return null;
    const id = v instanceof Ref ? v.id : v;
    if (!this.#all.has(id)) this.#all.set(id, { v, reads: 0, addresses: new Map() });
    const thing = this.#all.get(id);
    thing.reads++;
    thing.addresses.set(key, (thing.addresses.get(key) ?? 0) + 1);
    return { thing, key };
  }
  /** One that never got its value. */
  forget({ thing, key }) {
    thing.reads--;
    const times = thing.addresses.get(key) - 1;
    if (times) thing.addresses.set(key, times);
    else thing.addresses.delete(key);
  }
  get most() {
    return [...this.#all.values()]
      .map((thing) => ({ ...thing, addresses: thing.addresses.size }))
      .filter(({ reads, addresses }) => reads >= FEW && addresses >= FEW / 10)
      .sort((a, b) => b.reads - a.reads)
      .slice(0, MOST);
  }
}

/**
 * [{ v, reads, addresses }], the most read one first. `addresses` says how many different ones were read. Only values
 * are needed for that and no formulas, so src/step-check.js reads the trace, which is much quicker. Where it does not
 * know what a read gave, the trace is followed.
 */
export function mostRead(records) {
  const things = new Things();
  const last = new WeakMap(); // Function that runs -> its last read
  let isUnsure = false;
  const read = (f, v, key) => last.set(f, things.add(v, key));
  const check = new StepCheck(records, stepsOf(records), {
    touch: (object, key, isWrite, f) => isWrite || read(f, object, key),
    call: (target, given, hasReceiver, f) => {
      const piece = hasReceiver && target.what === 'native' ? pieceOf(target.about, given) : null;
      read(f, piece?.text, piece?.at);
    },
    resized: (name, list, before) => name === 'pop' && before > 0 && things.add(list, before - 1),
    // A getter of the script gives something else than what lies in the list.
    enter: (_, caller) => (isUnsure ||= !!caller && isReading(caller) && !!last.get(caller)),
  }).run();
  if (isUnsure || check.odd) return mostReadFollowed(records);
  // The trace can end before V8 said what the last read gave.
  for (const f of check.waiting) if (last.get(f) && (isReading(f) || isCalling(f))) things.forget(last.get(f));
  return things.most;
}
/** The same with Shadow, which follows every value. */
export function mostReadFollowed(records) {
  const things = new Things();
  const shadow = new Shadow(records, {
    load: (_, object, key) => things.add(object.v, key.v),
    call: ({ name, args }) => {
      const piece = pieceOf(name, args.map((node) => node?.v)); // prettier-ignore
      if (piece) things.add(piece.text, piece.at);
    },
    head: () => shadow.cutRound(),
  });
  shadow.run(stepsOf(records));
  return things.most;
}

const nameOf = (v) => {
  if (typeof v === 'string') return `a text of ${v.length} characters (${JSON.stringify(v.slice(0, 20))})`;
  if (v.what === 'text') return `a text of ${v.length} characters (${JSON.stringify(v.about.slice(0, 20))})`;
  return v.what === 'Array' ? `the list #${v.id}` : `the ${v.about} #${v.id}`;
};
// A dispatcher is looked for in the first steps only, and what lies behind them may well pick code.
function pickedNothing(records) {
  const { steps, starts } = lateCode(records, stepsOf(records), LOOKED);
  const millions = (n) => `${Math.round(n / 1e6)} million`;
  if (steps <= LOOKED) return 'None of it was seen to pick code.';
  const where = `in the first ${millions(LOOKED)} steps`;
  const rest = `Of the other ${millions(steps - LOOKED)}`;
  if (!starts.length) return `None of it was seen to pick code ${where}. ${rest} none ran code that was new.`;
  const read = `only the beginning of new code was read, at ${starts.length} places`;
  return `None of it was seen to pick code ${where}. ${rest} ${read}.`;
}
/** One sentence for a person, or nothing. */
export function mostReadText(records) {
  const all = mostRead(records);
  if (!all.length) return 'Nothing was read by number often enough to be a program.';
  const each = all.map(({ v, reads, addresses }) => `${nameOf(v)} read ${reads} times at ${addresses} addresses`);
  return `Read by number most: ${each.join('; ')}. ${pickedNothing(records)}`;
}
