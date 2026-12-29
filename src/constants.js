// What an expression of a script gives, if that can be told from the text alone, and how a value is written.
import { targetsOf, walk } from './scopes.js';
import { CALC } from './shadow.js';

const ONE = {
  '-': (a) => -a,
  '+': (a) => +a,
  '!': (a) => !a,
  '~': (a) => ~a,
  typeof: (a) => typeof a,
  void: () => undefined,
};
const NAMED = { undefined, NaN, Infinity };
const LONGEST = 100_000; // Of a text that is put together
const isEmpty = (n) =>
  (n.type === 'ArrayExpression' && !n.elements.length) || (n.type === 'ObjectExpression' && !n.properties.length);

// `of`: from scopes.js. `known`: gives the value node of a variable that never changes, to look through its name.
export class Constants {
  #found = new Map();
  constructor(of, known = () => null) {
    Object.assign(this, { of, known });
  }
  // { v } or null
  get(node) {
    if (!node) return null;
    if (!this.#found.has(node)) {
      this.#found.set(node, null); // A variable that is made from itself
      this.#found.set(node, this.#work(node));
    }
    return this.#found.get(node);
  }
  #work(node) {
    switch (node.type) {
      case 'Literal':
        return node.regex || typeof node.value === 'bigint' || node.bigint ? null : { v: node.value };
      case 'Identifier': {
        const variable = this.of.get(node);
        if (variable === null) return Object.hasOwn(NAMED, node.name) ? { v: NAMED[node.name] } : null;
        return variable ? this.get(this.known(variable)) : null;
      }
      case 'UnaryExpression': {
        if (node.operator === '!' && isEmpty(node.argument)) return { v: false };
        const a = Object.hasOwn(ONE, node.operator) && this.get(node.argument);
        return a ? { v: ONE[node.operator](a.v) } : null;
      }
      case 'BinaryExpression': {
        const [a, b] = [this.get(node.left), this.get(node.right)];
        if (!a || !b || !Object.hasOwn(CALC, node.operator)) return null;
        const v = CALC[node.operator](a.v, b.v);
        return typeof v === 'string' && v.length > LONGEST ? null : { v };
      }
      case 'TemplateLiteral':
        return node.expressions.length ? null : { v: node.quasis[0].value.cooked };
      default:
        return null;
    }
  }
}

export function written(v) {
  if (typeof v === 'string') return JSON.stringify(v).replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029');
  if (Object.is(v, -0)) return '-0';
  return String(v);
}
// Whether an expression does nothing but give a value, and the same one wherever it stands.
export function isPlain(node) {
  if (!node) return true;
  if (/^(Literal|Identifier|ThisExpression|FunctionExpression|ArrowFunctionExpression)$/.test(node.type)) return true;
  if (node.type === 'UnaryExpression') return node.operator !== 'delete' && isPlain(node.argument);
  if (node.type === 'BinaryExpression') return isPlain(node.left) && isPlain(node.right);
  if (node.type === 'TemplateLiteral') return !node.expressions.length;
  if (node.type === 'ArrayExpression') return node.elements.every((x) => x && isPlain(x));
  if (node.type === 'ObjectExpression')
    return node.properties.every((p) => p.type === 'Property' && !p.computed && p.kind === 'init' && isPlain(p.value));
  return false;
}

// A function that only passes its arguments on to one operation, as { params, body }, or null: `(a, b) => a < b`.
// Every parameter has to stand there once and in order, so that arguments can take their places.
export function relayOf(node) {
  if (!/^(FunctionExpression|ArrowFunctionExpression|FunctionDeclaration)$/.test(node?.type)) return null;
  if (node.async || node.generator || node.params.some((p) => p.type !== 'Identifier')) return null;
  let { body } = node;
  if (body.type === 'BlockStatement') {
    if (body.body.length !== 1 || body.body[0].type !== 'ReturnStatement') return null;
    body = body.body[0].argument;
  }
  if (!body || !/^(BinaryExpression|LogicalExpression|CallExpression)$/.test(body.type)) return null;
  const params = node.params.map((p) => p.name);
  const seen = [];
  for (const x of walk(body)) {
    if (/Function|Class|Await|Yield|This|Spread|Update|Assignment/.test(x.type)) return null;
    if (x.type === 'Identifier' && params.includes(x.name)) seen.push(x.name);
  }
  return seen.join() === params.join() ? { params: node.params.flatMap(targetsOf), body } : null;
}
