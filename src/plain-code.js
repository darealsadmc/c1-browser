// Brings code into one form, whoever wrote or minified it: names of variables, quotes, commas instead of semicolons,
// `a && b()` instead of `if`, `void 0` and `!0`, `a["b"]` instead of `a.b`, code behind a return in an else or not.
// The result is a tree of lists, the first entry being what it is. Only for comparing; nobody runs it.
//
//   statement  ['if', test, yes, no]  ['for', test, step, body]  ['=', to, value]  ['return', value]  ...
//   leaves     ['var', variable]  ['global', name]  ['text', value]  ['number', value]  ['function', node]
import { below, isFunction } from './scopes.js';

const MIRRORED = { '<': '>', '>': '<', '<=': '>=', '>=': '<=', '==': '==', '===': '===', '!=': '!=', '!==': '!==' };
const OPPOSITE = { '==': '!=', '!=': '==', '===': '!==', '!==': '===' };
const JUMPS = new Set(['return', 'throw', 'break', 'continue']);
const CONSTANTS = new Set(['text', 'number', 'undefined', 'null', 'true', 'false']);
const UNDEFINED = ['undefined'];
const NEXT = ['continue', ['nearest']];
const STOP = ['break', ['nearest']];
const isConstant = ([what]) => CONSTANTS.has(what);
// Whether a statement is this jump, which goes nowhere far.
const isJump = (s, [how, [where]]) => s?.[0] === how && s[1][0] === where;
const isOnly = (list, jump) => list.length === 1 && isJump(list[0], jump);

const endsIn = (list) => {
  const last = list.at(-1);
  if (!last) return false;
  return JUMPS.has(last[0]) || (last[0] === 'if' && endsIn(last[2]) && endsIn(last[3]));
};
// Where only true or false counts.
const truth = (test) => (test[0] === '!' && test[1][0] === '!' ? truth(test[1][1]) : test);
function not(test) {
  if (test[0] === '!') return truth(test[1]);
  return OPPOSITE[test[0]] ? [OPPOSITE[test[0]], ...test.slice(1)] : ['!', test];
}
function branch(test, yes, no) {
  const plain = truth(test);
  if (!yes.length && no.length) return branch(not(plain), no, []);
  return plain[0] === '!' && no.length ? ['if', plain[1], no, yes] : ['if', plain, yes, no];
}
// What comes after `if (a) return` belongs to the other way, and nothing comes after a jump.
function joined(given) {
  const list = [...given];
  for (let n = list.length - 2; n >= 0; n--) {
    const [what, test, yes, no] = list[n];
    if (what !== 'if') continue;
    const rest = list.slice(n + 1);
    if (endsIn(yes) && !endsIn(no)) list.splice(n, Infinity, branch(test, yes, [...no, ...rest]));
    else if (endsIn(no) && !endsIn(yes)) list.splice(n, Infinity, branch(test, [...yes, ...rest], no));
  }
  const jump = list.findIndex((s) => JUMPS.has(s[0]));
  return jump < 0 ? list : list.slice(0, jump + 1);
}
// Without the jumps at the end that lead where the code goes anyway.
function without(jump, list) {
  const last = list.at(-1);
  if (!last) return list;
  if (isJump(last, jump)) return without(jump, list.slice(0, -1));
  if (last[0] !== 'if') return list;
  const [, test, yes, no] = last;
  const ways = [without(jump, yes), without(jump, no)];
  if (ways[0] === yes && ways[1] === no) return list;
  return [...list.slice(0, -1), branch(test, ...ways)];
}
// `for (;;) { if (a) break; ... }` is `while (!a) ...`
function loop(test, step, body) {
  const rest = without(NEXT, body);
  const [first] = rest;
  if (test[0] === 'true' && rest.length === 1 && first[0] === 'if') {
    const [, stop, yes, no] = first;
    if (isOnly(yes, STOP)) return ['for', not(stop), step, no];
    if (isOnly(no, STOP)) return ['for', stop, step, yes];
  }
  return ['for', test, step, rest];
}

const STATEMENTS = {
  EmptyStatement: () => [],
  BlockStatement: (node, me) => me.list(node.body),
  ExpressionStatement: (node, me) => (node.directive === undefined ? me.effect(node.expression) : []),
  FunctionDeclaration: (node, me) => [['=', me.value(node.id), ['function', node]]],
  VariableDeclaration: (node, me) =>
    node.declarations
      .filter((d) => d.init)
      .flatMap(({ id, init }) => me.before(init, (value) => ['=', me.value(id), value])),
  IfStatement: ({ test, consequent, alternate }, me) =>
    me.before(test, (t) => branch(t, me.statement(consequent), alternate ? me.statement(alternate) : [])),
  ReturnStatement: (node, me) => me.leave('return', node.argument),
  ThrowStatement: (node, me) => me.leave('throw', node.argument),
  WhileStatement: ({ test, body }, me) => [loop(truth(me.value(test)), [], me.statement(body))],
  ForStatement: ({ init, test, update, body }, me) => {
    const isDeclared = init?.type === 'VariableDeclaration';
    const first = init ? me[isDeclared ? 'statement' : 'effect'](init) : [];
    const until = test ? truth(me.value(test)) : ['true'];
    return [...first, loop(until, update ? me.effect(update) : [], me.statement(body))];
  },
  DoWhileStatement: ({ test, body }, me) => [['do', truth(me.value(test)), without(NEXT, me.statement(body))]],
  ForInStatement: (node, me) => me.each(node),
  ForOfStatement: (node, me) => me.each(node),
  SwitchStatement: ({ discriminant, cases }, me) => {
    const all = cases.map((c) => ['case', c.test ? me.value(c.test) : ['default'], me.list(c.consequent)]);
    return me.before(discriminant, (value) => ['switch', value, all]);
  },
  TryStatement: ({ block, handler, finalizer }, me) => {
    const parts = [block, handler?.body, finalizer].map((x) => (x ? me.statement(x) : []));
    return [['try', ...parts]];
  },
  LabeledStatement: (node, me) => [['label', me.statement(node.body)]],
  BreakStatement: (node) => [node.label ? ['break', ['label']] : STOP],
  ContinueStatement: (node) => [node.label ? ['continue', ['label']] : NEXT],
};

// Expressions whose value nobody uses. Those that are not here are what they are as a value.
const EFFECTS = {
  SequenceExpression: (node, me) => node.expressions.flatMap((e) => me.effect(e)),
  LogicalExpression: (node, me) => {
    const { operator, left, right } = node;
    if (operator === '??') return [me.value(node)];
    return me.before(left, (test) => branch(operator === '&&' ? test : not(test), me.effect(right), []));
  },
  ConditionalExpression: ({ test, consequent, alternate }, me) =>
    me.before(test, (t) => branch(t, me.effect(consequent), me.effect(alternate))),
  UnaryExpression: (node, me) => (/^(void|!)$/.test(node.operator) ? me.effect(node.argument) : [me.value(node)]),
  UpdateExpression: (node, me) => [[`${node.operator[0]}=`, me.value(node.argument), ['number', 1]]],
  AssignmentExpression: (node, me) => me.before(node.right, (value) => [node.operator, me.value(node.left), value]),
};

const pair = (node, me) => [node.operator, me.value(node.left), me.value(node.right)];
const VALUES = {
  Identifier: (node, me) => me.name(node),
  Literal: ({ value, regex, bigint, raw }) => {
    if (regex) return ['pattern', `/${regex.pattern}/${regex.flags}`];
    if (bigint) return ['bigint', bigint];
    if (value === null || typeof value === 'boolean') return [String(value)];
    return [typeof value === 'number' ? 'number' : 'text', value ?? raw];
  },
  TemplateLiteral: ({ quasis, expressions }, me) => {
    const texts = quasis.map((q) => ['text', q.value.cooked]);
    return expressions.length ? ['template', ...texts, ...expressions.map((e) => me.value(e))] : texts[0];
  },
  UnaryExpression: ({ operator, argument }, me) => {
    const x = me.value(argument);
    if (operator === 'void' && isConstant(x)) return UNDEFINED;
    if (operator === '!' && x[0] === 'number') return [x[1] ? 'false' : 'true'];
    if (operator === '-' && x[0] === 'number') return ['number', -x[1]];
    return operator === '!' ? not(x) : [`${operator} `, x];
  },
  BinaryExpression: (node, me) => {
    const [operator, a, b] = pair(node, me);
    const other = MIRRORED[operator];
    const turned = other && isConstant(a) && !isConstant(b) ? [other, b, a] : [operator, a, b];
    // Both sides are texts, so minifiers write the shorter sign.
    const isType = turned[1][0] === 'typeof ' && turned[2][0] === 'text' && /^[!=]=$/.test(turned[0]);
    return isType ? [`${turned[0]}=`, turned[1], turned[2]] : turned;
  },
  MemberExpression: ({ object, property, computed }, me) => {
    const key = computed ? me.value(property) : ['text', property.name ?? `#${property.id?.name}`];
    return ['.', me.value(object), key[0] === 'text' ? ['key', key[1]] : key];
  },
  ConditionalExpression: ({ test, consequent, alternate }, me) => {
    const [is, yes, no] = [truth(me.value(test)), me.value(consequent), me.value(alternate)];
    return is[0] === '!' ? ['?', is[1], no, yes] : ['?', is, yes, no];
  },
  LogicalExpression: pair,
  AssignmentExpression: pair,
  Property: ({ key, value, computed }, me) => {
    const isName = !computed && (key.type === 'Identifier' || key.type === 'Literal');
    return ['property', isName ? ['key', String(key.name ?? key.value)] : me.value(key), me.value(value)];
  },
};

export class PlainCode {
  #of;
  /** `of` is that of scopesOf(): which variable an identifier stands for. */
  constructor(of) {
    this.#of = of;
  }

  /** What a function does, as a list of statements. Parameters that are more than a name come first. */
  body({ params, body }) {
    const given = params.filter((p) => p.type !== 'Identifier').map((p) => ['parameter', this.value(p)]);
    const list = body.type === 'BlockStatement' ? this.list(body.body) : this.leave('return', body);
    return [...given, ...without(['return', UNDEFINED], list)];
  }

  list(nodes) {
    // Functions are there from the beginning, wherever they are written.
    const isHoisted = (n) => n.type === 'FunctionDeclaration';
    const all = [...nodes.filter(isHoisted), ...nodes.filter((n) => !isHoisted(n))];
    return joined(all.flatMap((n) => this.statement(n)));
  }
  statement(node) {
    const make = STATEMENTS[node.type];
    return make ? make(node, this) : [this.value(node)];
  }
  effect(node) {
    const make = EFFECTS[node.type];
    return make ? make(node, this) : [this.value(node)];
  }
  each({ type, left, right, body }) {
    const to = left.type === 'VariableDeclaration' ? left.declarations[0].id : left;
    return [[type, this.value(to), this.value(right), without(NEXT, this.statement(body))]];
  }
  leave(how, node) {
    if (!node) return [[how, UNDEFINED]];
    if (node.type !== 'ConditionalExpression') return this.before(node, (value) => [how, value]);
    const { test, consequent, alternate } = node;
    return this.before(test, (t) => branch(t, this.leave(how, consequent), this.leave(how, alternate)));
  }

  /** `make(value)` with everything in front of it that happens before: `(a(), b)`, and `c` in `(c = d) > 1`. */
  before(node, make) {
    if (node.type === 'SequenceExpression') {
      const { expressions } = node;
      return [...expressions.slice(0, -1).flatMap((e) => this.effect(e)), ...this.before(expressions.at(-1), make)];
    }
    const first = this.#firstOf(node);
    if (first?.type !== 'AssignmentExpression' || first.left.type !== 'Identifier') return [make(this.value(node))];
    this.#done = first;
    const value = make(this.value(node));
    this.#done = null;
    return [...this.effect(first), value];
  }
  #done; // An assignment that stands in front already, so that only its variable is left
  // What an expression looks at first.
  #firstOf(node) {
    if (node.type === 'BinaryExpression') {
      const { left, right } = node;
      const isFixed = left.type === 'Literal' || (left.type === 'UnaryExpression' && left.argument.type === 'Literal');
      return this.#firstOf(isFixed ? right : left);
    }
    if (node.type === 'MemberExpression') return this.#firstOf(node.object);
    if (node.type === 'UnaryExpression') return this.#firstOf(node.argument);
    return node;
  }

  value(node) {
    if (node === null) return ['none'];
    if (node === this.#done) return this.value(node.left);
    if (isFunction(node)) return ['function', node];
    const make = VALUES[node.type];
    return make ? make(node, this) : [node.type, node.operator ?? '', ...below(node).map((x) => this.value(x))];
  }
  name(node) {
    if (!this.#of.has(node)) return ['name', node.name];
    const variable = this.#of.get(node);
    if (variable) return ['var', variable];
    return node.name === 'undefined' ? UNDEFINED : ['global', node.name];
  }
}
