// Formulas as somebody writes them in JavaScript, in the form of src/formula.js, and what they give for chosen values.
// What cannot be calculated from numbers and texts alone, such as r[3], stands for one unknown value: the same words
// always for the same one.
import { text } from './formula.js';
import { parse } from './scopes.js';
import { CALC } from './shadow.js';

const UNARY = { '-': 'neg', '~': 'not', '!': '!', typeof: 'typeof' };
const NAMED = new Map(Object.entries({ undefined, NaN, Infinity }));
const MATH = new Set(
  'abs acos acosh asin asinh atan atan2 atanh cbrt ceil clz32 cos cosh exp expm1 floor fround hypot log log10 log1p log2 max min pow round sign sin sinh sqrt tan tanh trunc'.split(
    ' ',
  ),
);
const OF_TEXT = new Set('at charAt charCodeAt codePointAt concat indexOf slice substr substring'.split(' '));
const ALONE = {
  String,
  Number,
  Boolean,
  BigInt,
  parseInt: Number.parseInt,
  parseFloat: Number.parseFloat,
  asUintN: BigInt.asUintN,
  asIntN: BigInt.asIntN,
  fromCharCode: String.fromCharCode,
};
const MOST = 5000; // Parts of one formula

/** The formula of a JavaScript expression. An error says what is not one. */
export function formulaOf(source) {
  let tree;
  try {
    parse(`[${source}\n]`); // `x) + (y` is an expression only inside of ( and )
    tree = parse(`(${source}\n)`);
  } catch (e) {
    throw new Error(`This is not an expression: ${String(e.message).slice(0, 100)}`, { cause: e });
  }
  const [statement, ...more] = tree.body;
  if (more.length || statement?.type !== 'ExpressionStatement') throw new Error('This is not one expression');
  let parts = 0;
  const visit = (node) => {
    if (++parts > MOST) throw new Error(`The formula has more than ${MOST} parts`);
    return made(node, visit);
  };
  return visit(statement.expression);
}

function made(node, visit) {
  switch (node.type) {
    case 'ParenthesizedExpression':
      return visit(node.expression);
    case 'Literal':
    case 'NumericLiteral':
    case 'StringLiteral':
    case 'BooleanLiteral':
      if (node.regex) break;
      return ['num', node.value];
    case 'BigIntLiteral':
      return ['num', BigInt(node.bigint ?? node.value)];
    case 'Identifier':
      return NAMED.has(node.name) ? ['num', NAMED.get(node.name)] : ['var', node.name];
    case 'UnaryExpression':
      if (node.operator === '+') return ['-', visit(node.argument), ['num', 0]]; // Which fails for a BigInt as well
      if (node.operator === '-' && typeof node.argument.value === 'number') return ['num', -node.argument.value];
      if (node.operator in UNARY) return [UNARY[node.operator], visit(node.argument)];
      break;
    case 'BinaryExpression':
      if (node.operator in CALC) return [node.operator, visit(node.left), visit(node.right)];
      break;
    case 'LogicalExpression':
      if (node.operator !== '??') return [node.operator, visit(node.left), visit(node.right)];
      break;
    case 'ConditionalExpression':
      return ['?', visit(node.test), visit(node.consequent), visit(node.alternate)];
    case 'MemberExpression':
      if (node.optional) break;
      return ['cell', visit(node.object), node.computed ? visit(node.property) : ['num', node.property.name]];
    case 'CallExpression':
      return called(node, visit);
    default:
  }
  throw new Error(`${node.type} has no place in a formula. Give one expression of numbers, texts and names`);
}
function called({ callee, arguments: given, optional }, visit) {
  if (optional || given.some((a) => a.type === 'SpreadElement'))
    throw new Error('A call here has a fixed list of values');
  const all = given.map(visit);
  if (callee.type === 'Identifier') return ['call', callee.name, null, ...all];
  if (callee.type !== 'MemberExpression' || callee.computed)
    throw new Error('Only functions with a name are understood');
  const { name } = callee.property;
  const owner = callee.object.type === 'Identifier' ? callee.object.name : '';
  if (owner === 'Math' && name === 'imul' && all.length === 2) return ['imul', ...all];
  if ((owner === 'Math' && MATH.has(name)) || (owner === 'BigInt' && /^as(Int|Uint)N$/.test(name)))
    return ['call', name, null, ...all];
  if (owner === 'String' && name === 'fromCharCode') return ['call', name, null, ...all];
  return ['call', name, visit(callee.object), ...all];
}

// --- What a formula gives ---

const LAZY = new Set(['?', '&&', '||']);
const isText = (f, kinds) =>
  (f[0] === 'num' && typeof f[1] === 'string') ||
  (f[0] === 'call' && !f[2] && /^(String|fromCharCode)$/.test(f[1])) ||
  (f[0] === 'call' && f[2] && isText(f[2], kinds) && !/^(charCodeAt|codePointAt|indexOf)$/.test(f[1])) ||
  (f[0] === 'cell' && isText(f[1], kinds) && !(f[2][0] === 'num' && f[2][1] === 'length')) ||
  (f[0] === '+' && (isText(f[1], kinds) || isText(f[2], kinds))) ||
  kinds[text(f)] === 'text';

/** Whether a part is calculated from the parts inside it. Everything else is an unknown value of its own. */
export function isCalculated(f, kinds) {
  const [op, name, self] = f;
  if (op === 'num' || op === 'typeof' || LAZY.has(op) || Object.hasOwn(CALC, op)) return true;
  if (op === 'char' || op === 'cell') return isText(f[1], kinds);
  if (op !== 'call') return false;
  return self ? OF_TEXT.has(name) && isText(self, kinds) : MATH.has(name) || Object.hasOwn(ALONE, name);
}
/** Whether a method of this name gives the same for the same text. */
export const isTextMethod = (name) => OF_TEXT.has(name);
export const inside = (f) => f.slice(1).filter(Array.isArray);

/** The unknown values of some formulas: text -> the part of the formula. */
export function unknownsOf(formulas, kinds = {}) {
  const found = new Map();
  const visit = (f) => {
    if (isCalculated(f, kinds)) inside(f).forEach(visit);
    else found.set(text(f), f);
  };
  formulas.forEach(visit);
  return found;
}

/** Thrown where a BigInt would get so long that it takes all the memory. It says nothing about the formula. */
export class TooLong extends Error {
  name = 'TooLong';
}
const LONGEST = 5000n; // Bits that one step may add

/** One operator with its values. */
export function operate(op, a, b) {
  if (typeof a === 'bigint' && typeof b === 'bigint') {
    const by = op === '>>' ? -b : op === '<<' || op === '**' ? b : 0n;
    if (by > LONGEST && a !== 0n && (op !== '**' || (a !== 1n && a !== -1n))) throw new TooLong('Too many bits');
  }
  return CALC[op](a, b);
}

/** What it gives. `values`: text of an unknown value -> its value. Errors are those that JavaScript has. */
export function calculate(f, values, kinds = {}) {
  const at = (g) => calculate(g, values, kinds);
  if (f[0] === 'num') return f[1];
  if (!isCalculated(f, kinds)) return values.get(text(f));
  if (f[0] === '?') return at(f[1]) ? at(f[2]) : at(f[3]);
  if (f[0] === '&&') return at(f[1]) && at(f[2]);
  if (f[0] === '||') return at(f[1]) || at(f[2]);
  if (f[0] === 'typeof') return typeof at(f[1]);
  if (f[0] === 'char') return at(f[1]).charCodeAt(at(f[2]));
  if (f[0] === 'cell') return at(f[1])[at(f[2])];
  if (f[0] !== 'call') return operate(f[0], ...f.slice(1).map(at));
  const [, name, self, ...given] = f;
  const all = given.map(at);
  if (self) return at(self)[name](...all);
  return MATH.has(name) ? Math[name](...all) : ALONE[name](...all);
}
