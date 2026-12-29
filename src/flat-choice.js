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
const ACTS = /^(Call|New|Assignment|Update|Await|Yield|TaggedTemplate|Import)Expression$/;
const has = (node, is) => !isFunction(node) && (is(node) || below(node).some((x) => has(x, is)));
const acts = (node) => has(node, (x) => ACTS.test(x.type) || x.operator === 'delete');
const reads = (node) => has(node, (x) => x.type === 'MemberExpression'); // It can end with an error
// Whether one expression can give another one a new value. A call can change everything but a constant.
function canChange(node, other) {
  if (!acts(node) || !has(other, (x) => !/^(Literal|Array|Unary|Binary|TemplateElement)/.test(x.type))) return false;
  const targets = [];
  const isOwn = (x) => {
    if (!ACTS.test(x.type) && x.operator !== 'delete') return false;
    const target = x.type === 'AssignmentExpression' ? x.left : x.argument;
    if (target?.type !== 'Identifier' || !/^(Assignment|Update)/.test(x.type)) return true;
    targets.push(target.name);
    return false;
  };
  return has(node, isOwn) || has(other, (x) => x.type === 'Identifier' && targets.includes(x.name));
}
/**
 * In `next[a ? 1 : 0]`, `5 + (a < b) * 3` or `a && 5 || 7`: what is one of two things. Its condition is then asked
 * before the rest, so nothing that is calculated before it may do something, and the condition may not change what
 * stands before it. `before`: what is calculated before `node`. Every variable has a name of its own.
 */
export function choiceOf(node, before = []) {
  const found = firstChoice(node, before);
  if (!found || !found.before.length) return found;
  const isMoved = found.before.some(acts) || found.before.some((x) => canChange(found.test, x));
  return isMoved || (reads(found.test) && found.before.some(reads)) ? null : found;
}
function firstChoice(node, before) {
  if (isFunction(node)) return null;
  if (node.type === 'ConditionalExpression')
    return { node, before, test: node.test, yes: node.consequent, no: node.alternate };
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
    return { node, before, test: left.left, yes: left.right, no: node.right };
  }
  const isTruth = (node.type === 'BinaryExpression' && COMPARES.has(node.operator)) || (node.type === 'UnaryExpression' && node.operator === '!'); // prettier-ignore
  if (isTruth) return { node, before, test: node, yes: truth(true), no: truth(false) };
  const passed = [...before];
  for (const x of below(node)) {
    const found = firstChoice(x, passed);
    if (found) return found;
    passed.push(x);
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
