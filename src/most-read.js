// What a script read most, by number: when no VM was found, this is where its program would have to be.
import { lateCode } from './late-code.js';
import { LOOKED } from './lift.js';
import { constant, isText, Ref, Shadow, stepsOf } from './shadow.js';

const MOST = 3; // That are named
const FEW = 100; // Reads that say nothing
const TAKES = /^(charCodeAt|codePointAt|charAt|at|slice|substring|substr)$/; // A piece of a text, by its number
const LISTS = /^(Array|text|typed)$/;

/** [{ v, reads, addresses }], the most read one first. `addresses` says how many different ones were read. */
export function mostRead(records) {
  const things = new Map();
  const load = (node, { v }, { v: key }) => {
    const isList = typeof v === 'string' || (v instanceof Ref && LISTS.test(v.what));
    if (!isList || !Number.isInteger(key)) return;
    const id = v instanceof Ref ? v.id : v;
    if (!things.has(id)) things.set(id, { v, reads: 0, addresses: new Set() });
    const thing = things.get(id);
    thing.reads++;
    thing.addresses.add(key);
  };
  // `text.slice(n, n + 2)`, also as `slice.call(text, n, n + 2)`.
  const call = (node) => {
    const [self, first, second] = node.args;
    const isBorrowed = node.name === 'call' && self?.v instanceof Ref;
    const [name, text, at] = isBorrowed ? [self.v.about, first, second] : [node.name, self, first];
    if (TAKES.test(name) && text && isText(text.v)) load(node, text, at ?? constant(0));
  };
  const shadow = new Shadow(records, { load, call, head: () => shadow.cutRound() });
  shadow.run(stepsOf(records));
  return [...things.values()]
    .map((thing) => ({ ...thing, addresses: thing.addresses.size }))
    .filter(({ reads, addresses }) => reads >= FEW && addresses >= FEW / 10)
    .sort((a, b) => b.reads - a.reads)
    .slice(0, MOST);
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
