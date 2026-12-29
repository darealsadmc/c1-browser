// Looks at expressions that choose between two things, for src/unflatten.js.
import { withParts } from './rewrite.js';
import { below, isFunction } from './scopes.js';

export const COMPARES = new Set(['==', '!=', '===', '!==', '<', '>', '<=', '>=']);
const truth = (value) => ({ type: 'Literal', value });

// The first condition of a statement that begins with one: `if (s == 1) …`, `s == 1 ? … : …`, `s == 1 && …`.
export function decisionOf(node) {
  switch (node?.type) {
    case 'IfStatement':
    case 'ConditionalExpression':
      return node.test;
    case 'LogicalExpression':
      return node.left;
    case 'BlockStatement':
      return decisionOf(node.body[0]);
    case 'ExpressionStatement':
      return decisionOf(node.expression);
    case 'SequenceExpression':
      return decisionOf(node.expressions[0]);
    default:
      return null;
  }
}
// In `next[a ? 1 : 0]`, `5 + (a < b) * 3` or `a && 5 || 7`: what is one of two things, if it is the first that is not
// known. Everything else in the expression has to be known in the end, so the order in which it is calculated does not
// matter.
export function choiceOf(node) {
  if (isFunction(node)) return null;
  if (node.type === 'ConditionalExpression') return { node, test: node.test, yes: node.consequent, no: node.alternate };
  const { left } = node;
  if (
    node.type === 'LogicalExpression' &&
    node.operator === '||' &&
    left.type === 'LogicalExpression' &&
    left.operator === '&&' &&
    left.right.type === 'Literal' &&
    left.right.value
  ) {
    // prettier-ignore
    return { node, test: left.left, yes: left.right, no: node.right };
  }
  const isTruth = (node.type === 'BinaryExpression' && COMPARES.has(node.operator)) || (node.type === 'UnaryExpression' && node.operator === '!'); // prettier-ignore
  if (isTruth) return { node, test: node, yes: truth(true), no: truth(false) };
  for (const x of below(node)) {
    const found = choiceOf(x);
    if (found) return found;
  }
  return null;
}
// Everything in an expression but its conditions, which only choose.
export function* calculatedFrom(node) {
  if (isFunction(node) || (node.type === 'BinaryExpression' && COMPARES.has(node.operator))) return;
  yield node;
  for (const x of below(node))
    if (!(node.type === 'ConditionalExpression' && x === node.test)) yield* calculatedFrom(x);
}
// A copy of an expression with another part.
export function replaced(node, part, to) {
  if (node === part) return to;
  const parts = {};
  const put = (key, value) => {
    if (value !== node[key]) parts[key] = value;
  };
  for (const [key, value] of Object.entries(node)) {
    if (value?.type) put(key, replaced(value, part, to));
    else if (Array.isArray(value)) {
      const list = value.map((x) => (x?.type ? replaced(x, part, to) : x));
      if (list.some((x, n) => x !== value[n])) put(key, list);
    }
  }
  // Names stay the same nodes, because the scope knows them by that.
  return Object.keys(parts).length ? withParts(node, parts) : node;
}
