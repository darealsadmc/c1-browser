// Methods that move the handlers of a list. The trace shows such a call and not what it wrote, but everything that it
// did follows from the list before and from its arguments.
import { DELETES, isCode, Ref } from './shadow.js';

const FOLLOWED = /^(copyWithin|fill|reverse|shift|splice|unshift)$/;
const LEAVES = new Set(
  (
    'at concat entries every filter find findIndex findLast findLastIndex flat flatMap forEach getOwnPropertyNames ' +
    'hasOwn hasOwnProperty includes indexOf isArray join keys lastIndexOf map reduce reduceRight slice some toReversed ' +
    'toSorted toSpliced toString values with'
  ).split(' '),
);

/**
 * The name of a function of the language, or `delete`, that can change one of these lists without a write that shows in
 * the trace. What the script's own functions write is seen. `lists`: their numbers.
 */
export function changerOf({ name, callee, args }, lists) {
  if (!args.some((node) => node?.v instanceof Ref && lists.has(node.v.id))) return null;
  if (name === DELETES) return 'delete';
  const target = /^(apply|call)$/.test(name) ? args[0]?.v : callee?.v;
  const isKnown = target instanceof Ref && target.what === 'native';
  return isKnown && !LEAVES.has(target.about) ? target.about : null;
}

/**
 * The list before and after such a call: [before, after], or null if that is not known. `at(n)` is the function that
 * was put at a place last, `length` how long the list is after the call.
 */
export function movedBy({ name, args: [list, ...args] }, lists, at, length) {
  if (!FOLLOWED.test(name) || !lists.has(list?.v?.id)) return null;
  const values = args.map(({ v }) => v);
  if (!values.every((v) => isCode(v) || v === undefined || Number.isInteger(v))) return null;
  const before = [];
  while (at(before.length)) before.push(at(before.length));
  const after = [...before];
  after[name](...values);
  return after.length === length && after.every(isCode) ? [before, after] : null;
}
