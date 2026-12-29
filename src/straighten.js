// Brings statements back into their order that stand as cases of a switch in a loop, while a text such as "3|0|1|2"
// says in which order they run.
import { isListed } from './rewrite.js';
import { isFunction, below } from './scopes.js';

const LOOP = /^(For(In|Of)?|While|DoWhile)Statement$/;

export function straighten(round) {
  const { change, scope, state } = round;
  for (const node of round.each(round.nodes)) {
    const found = shuffled(node, round);
    if (!found) continue;
    const { list, index, text } = found;
    if (!change.put(node, text)) continue;
    round.count('straightened');
    state.spent.add(list.name).add(index.name);
    // The index still counts nothing: its declaration goes as soon as nobody reads it.
    if (!isListed(node, scope.parents.get(node))) continue;
  }
}

function shuffled(node, round) {
  const { constants, scope } = round;
  const isEndless =
    (node.type === 'WhileStatement' && constants.get(node.test)?.v) ||
    (node.type === 'ForStatement' && !node.init && !node.update && (!node.test || constants.get(node.test)?.v));
  if (!isEndless || node.body.type !== 'BlockStatement') return null;
  const [pick, stop, ...more] = node.body.body.filter((s) => s.type !== 'EmptyStatement');
  if (pick?.type !== 'SwitchStatement' || stop?.type !== 'BreakStatement' || stop.label || more.length) return null;
  const { discriminant: d } = pick;
  if (d.type !== 'MemberExpression' || !d.computed || d.property.type !== 'UpdateExpression') return null;
  if (d.property.prefix || d.property.operator !== '++') return null;
  const [list, index] = [round.named(d.object), round.named(d.property.argument)];
  const order = list && orderOf(round.valueOf(list), round);
  const isOwn = index?.refs.length === 1 && index.declared.length === 1 && index.writes.length === 1;
  const from = isOwn && constants.get(index.init)?.v;
  if (!order || !Number.isInteger(from) || scope.of.get(d.property.argument) !== index) return null;

  const cases = new Map(pick.cases.map((c) => [constants.get(c.test)?.v, c.consequent]));
  if (cases.size !== pick.cases.length || cases.has(undefined)) return null;
  const run = [];
  let count = from;
  let isLeft = false; // By a return or a throw
  for (const key of order.slice(from)) {
    const statements = cases.get(key);
    count++;
    if (!statements) break;
    const last = statements.at(-1);
    const goesOn = last?.type === 'ContinueStatement' && !last.label;
    if (!goesOn && !/^(Return|Throw)Statement$/.test(last?.type)) return null;
    const own = goesOn ? statements.slice(0, -1) : statements;
    if (own.some((s) => leaves(s))) return null;
    run.push(...own);
    isLeft = !goesOn;
    if (isLeft) break;
  }
  const text = () => {
    const parts = run.map((s) => round.change.of(s));
    // Another script can see how far the index went. It is read once more than there are blocks.
    const end = isLeft ? count : count + (count === order.length ? 1 : 0);
    if (round.isShared(index)) parts.splice(parts.length - (isLeft ? 1 : 0), 0, `${index.name} = ${end};`);
    return parts.join('\n');
  };
  return { list, index, text };
}
function orderOf(node, { constants }) {
  if (node?.type === 'ArrayExpression') {
    const values = node.elements.map((x) => constants.get(x)?.v);
    return values.every((v) => typeof v === 'string') ? values : null;
  }
  if (node?.type !== 'CallExpression' || node.arguments.length !== 1 || node.callee.type !== 'MemberExpression')
    return null;
  const { object, property, computed } = node.callee;
  if ((computed ? constants.get(property)?.v : property.name) !== 'split') return null;
  const [text, by] = [constants.get(object)?.v, constants.get(node.arguments[0])?.v];
  return typeof text === 'string' && typeof by === 'string' ? text.split(by) : null;
}
// Whether a statement can jump out of the switch or on to the next round of the loop.
function leaves(node, { inLoop = false, inSwitch = false } = {}) {
  if (isFunction(node)) return false;
  if (node.type === 'BreakStatement') return !node.label && !inLoop && !inSwitch;
  if (node.type === 'ContinueStatement') return !node.label && !inLoop;
  const now = { inLoop: inLoop || LOOP.test(node.type), inSwitch: inSwitch || node.type === 'SwitchStatement' };
  return below(node).some((x) => leaves(x, now));
}
