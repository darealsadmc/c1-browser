// Works out expressions and small functions of a script without running it as code: only numbers, texts and lists, a
// few methods that nothing can change, and a limit on the steps. What it cannot tell throws Unknown.
import { isFunction, targetsOf } from './scopes.js';
import { CALC } from './shadow.js';

export class Unknown extends Error {}
const unknown = (what) => {
  throw new Unknown(what);
};

const STEPS = 20_000; // Of one question
const LONGEST = 100_000; // Letters or entries
const ONE = {
  '-': (a) => -a,
  '+': (a) => +a,
  '!': (a) => !a,
  '~': (a) => ~a,
  typeof: (a) => typeof a,
  void: () => undefined,
};
const wordsOf = (text) => new Set(text.split(' '));
const MATH = wordsOf('abs ceil floor imul max min pow round sign trunc clz32 sqrt');
// Methods that only read. Lists are never shared with the script, so these are the same everywhere.
const OF_TEXT = wordsOf('charAt charCodeAt codePointAt indexOf lastIndexOf slice split substr substring toLowerCase toUpperCase trim concat'); // prettier-ignore
const OF_LIST = wordsOf('at concat includes indexOf join lastIndexOf slice');
const isBasic = (v) => v === null || typeof v !== 'object';
const isAmount = (v) => typeof v === 'number' && Number.isInteger(v) && v >= 0;

class Leave {
  constructor(how, value) {
    Object.assign(this, { how, value });
  }
}

export class SmallRun {
  #steps = 0;
  #lists = new Map(); // Variable -> the list it always holds, or null
  /**
   * `scope`: from src/scopes.js. `constants`: from src/constants.js. `exists(variable, id)`: whether the variable
   * certainly has its value at that place.
   */
  constructor(scope, constants, exists = () => true) {
    Object.assign(this, { scope, constants, exists });
  }
  /**
   * The value of an expression, or Unknown is thrown. `held`: Map variable -> value for those that are known here; it
   * changes when the expression writes.
   */
  value(node, held) {
    this.#steps = 0;
    return this.#get(node, [held]);
  }

  #tick() {
    if (++this.#steps > STEPS) unknown('it takes too long');
  }
  #isGlobal(node, name) {
    const { of, assigned, isOpen } = this.scope;
    return node.type === 'Identifier' && node.name === name && of.get(node) === null && !assigned.has(name) && !isOpen;
  }

  #get(node, frames) {
    this.#tick();
    switch (node?.type) {
      case 'Literal':
        return node.regex || node.bigint ? unknown('a literal of another kind') : node.value;
      case 'TemplateLiteral':
        return this.#limited(
          node.quasis.map((q, n) => q.value.cooked + (node.expressions[n] ? this.#text(node.expressions[n], frames) : '')).join(''), // prettier-ignore
        );
      case 'Identifier':
        return this.#read(node, frames);
      case 'UnaryExpression': {
        if (!Object.hasOwn(ONE, node.operator)) return unknown(node.operator);
        const a = this.#get(node.argument, frames);
        if (!isBasic(a)) return node.operator === '!' ? false : unknown('a list in a calculation');
        return ONE[node.operator](a);
      }
      case 'BinaryExpression': {
        if (!Object.hasOwn(CALC, node.operator)) return unknown(node.operator);
        const [a, b] = [this.#get(node.left, frames), this.#get(node.right, frames)];
        return isBasic(a) && isBasic(b) ? this.#limited(CALC[node.operator](a, b)) : unknown('a list in a calculation');
      }
      case 'LogicalExpression': {
        const a = this.#get(node.left, frames);
        const isRight = { '&&': !!a, '||': !a, '??': a === null || a === undefined }[node.operator];
        return isRight ? this.#get(node.right, frames) : a;
      }
      case 'ConditionalExpression':
        return this.#get(this.#get(node.test, frames) ? node.consequent : node.alternate, frames);
      case 'SequenceExpression':
        return node.expressions.map((x) => this.#get(x, frames)).at(-1);
      case 'ArrayExpression':
        return this.#limited(
          node.elements.flatMap((x) => {
            if (!x) return unknown('a hole in a list');
            if (x.type !== 'SpreadElement') return [this.#get(x, frames)];
            const list = this.#get(x.argument, frames);
            return Array.isArray(list) ? list : unknown('something else is spread');
          }),
        );
      case 'MemberExpression':
        return this.#member(node, frames);
      case 'AssignmentExpression':
        return this.#assign(node, frames);
      case 'UpdateExpression': {
        const old = this.#number(node.argument, frames);
        const now = node.operator === '++' ? old + 1 : old - 1;
        this.#write(node.argument, now, frames);
        return node.prefix ? now : old;
      }
      case 'CallExpression':
        return this.#call(node, frames);
      default:
        return unknown(node?.type);
    }
  }
  #limited(v) {
    return (typeof v === 'string' || Array.isArray(v)) && v.length > LONGEST ? unknown('it gets too long') : v;
  }
  #text(node, frames) {
    const v = this.#get(node, frames);
    return isBasic(v) ? String(v) : unknown('a list in a text');
  }
  #number(node, frames) {
    const v = this.#get(node, frames);
    return typeof v === 'number' ? v : unknown('no number');
  }

  #frameOf(variable, frames) {
    return frames.findLast((f) => f.has(variable));
  }
  #read(node, frames) {
    const variable = this.scope.of.get(node);
    const frame = variable && this.#frameOf(variable, frames);
    if (frame) return frame.get(variable);
    const known = this.constants.get(node);
    if (known) return known.v;
    const { init, writes, declared } = variable ?? {};
    const isText =
      init?.type === 'Literal' && typeof init.value === 'string' && !writes.length && declared.length === 1;
    if (isText && this.exists(variable, node)) return init.value;
    const list = this.#listOf(variable);
    return (list && this.exists(variable, node) ? list : null) ?? unknown(`the variable ${node.name}`);
  }
  // A list that nothing changes after it was made.
  #listOf(variable) {
    if (!variable) return undefined;
    if (!this.#lists.has(variable)) {
      this.#lists.set(variable, undefined);
      const { init, writes, declared, refs } = variable;
      const isSteady = init?.type === 'ArrayExpression' && !writes.length && declared.length === 1;
      if (isSteady && refs.every((id) => this.#onlyReads(id))) {
        this.#lists.set(variable, Object.freeze(this.#get(init, [new Map()])));
      }
    }
    return this.#lists.get(variable);
  }
  #onlyReads(id) {
    const { parents } = this.scope;
    const above = parents.get(id);
    if (above.type === 'SpreadElement') return true;
    if (above.type !== 'MemberExpression' || above.object !== id) return false;
    const user = parents.get(above);
    if (user.type === 'CallExpression' && user.callee === above) return !above.computed && OF_LIST.has(above.property.name); // prettier-ignore
    const isTarget = (user.type === 'AssignmentExpression' && user.left === above) || user.type === 'UpdateExpression' || /Pattern|^For(In|Of)/.test(user.type); // prettier-ignore
    return !isTarget && !(user.type === 'UnaryExpression' && user.operator === 'delete');
  }

  #member(node, frames) {
    const held = this.#get(node.object, frames);
    const key = node.computed ? this.#get(node.property, frames) : node.property.name;
    if (!Array.isArray(held) && typeof held !== 'string') return unknown('a property of something else');
    if (key === 'length') return held.length;
    return isAmount(key) && key < held.length ? held[key] : unknown('an entry that is not there');
  }
  #write(target, value, frames) {
    if (target.type === 'Identifier') {
      const variable = this.scope.of.get(target);
      const frame = variable && this.#frameOf(variable, frames);
      if (!frame) return unknown('a write to something else');
      frame.set(variable, value);
      return value;
    }
    if (target.type !== 'MemberExpression' || !target.computed) return unknown('a write to something else');
    const list = this.#get(target.object, frames);
    const key = this.#get(target.property, frames);
    if (!Array.isArray(list) || Object.isFrozen(list) || !isAmount(key) || key > list.length) return unknown('a write outside of a list'); // prettier-ignore
    list[key] = value;
    this.#limited(list);
    return value;
  }
  #assign({ operator, left, right }, frames) {
    if (operator === '=') return this.#write(left, this.#get(right, frames), frames);
    const calculate = operator.slice(0, -1);
    if (!Object.hasOwn(CALC, calculate)) return unknown(operator);
    const [a, b] = [this.#get(left, frames), this.#get(right, frames)];
    if (!isBasic(a) || !isBasic(b)) return unknown('a list in a calculation');
    return this.#write(left, this.#limited(CALC[calculate](a, b)), frames);
  }

  #call(node, frames) {
    const { callee } = node;
    if (node.optional) return unknown('an optional call');
    const given = () =>
      node.arguments.flatMap((x) =>
        x.type === 'SpreadElement' ? this.#get(x.argument, frames) : [this.#get(x, frames)],
      );
    if (callee.type === 'MemberExpression') {
      const name = callee.computed ? this.#get(callee.property, frames) : callee.property.name;
      if (this.#isGlobal(callee.object, 'Math') && MATH.has(name)) return Math[name](...given().map(basic));
      if (this.#isGlobal(callee.object, 'String') && name === 'fromCharCode') return String.fromCharCode(...given().map(basic)); // prettier-ignore
      const held = this.#get(callee.object, frames);
      if (typeof held === 'string' && OF_TEXT.has(name)) return this.#limited(held[name](...given().map(basic)));
      if (Array.isArray(held) && OF_LIST.has(name)) return this.#limited(held[name](...given()));
      if (Array.isArray(held) && name === 'push' && !Object.isFrozen(held)) return this.#limited(held).push(...given());
      return unknown(`the method ${name}`);
    }
    if (this.#isGlobal(callee, 'parseInt')) return parseInt(...given().map(basic));
    if (this.#isGlobal(callee, 'String')) return this.#text(node.arguments[0], frames);
    if (this.#isGlobal(callee, 'Number')) return Number(basic(given()[0]));
    const fn = this.#functionOf(callee);
    return fn ? this.#enter(fn, given(), frames.length) : unknown('a call of something else');
  }
  #functionOf(callee) {
    if (isFunction(callee)) return callee;
    const variable = callee.type === 'Identifier' ? this.scope.of.get(callee) : null;
    if (!variable || variable.writes.length || variable.declared.length > 1) return null;
    return isFunction(variable.init) && this.exists(variable, callee) ? variable.init : null;
  }
  #enter(fn, given, depth) {
    if (depth > 40 || fn.async || fn.generator) return unknown('a function of another kind');
    // It sees its own variables and constants of the script, never those of whoever calls it.
    const frame = new Map();
    const { scope } = this;
    for (const v of scope.variables) if (v.scope.body.node === fn && v.kind !== 'function') frame.set(v, undefined);
    fn.params.forEach((p, n) => {
      if (p.type === 'RestElement') frame.set(scope.of.get(p.argument), given.slice(n));
      else if (p.type === 'AssignmentPattern' && p.left.type === 'Identifier') {
        frame.set(scope.of.get(p.left), given[n] === undefined ? this.#get(p.right, [frame]) : given[n]);
      } else if (p.type === 'Identifier') frame.set(scope.of.get(p), given[n]);
      else unknown('a pattern as a parameter');
    });
    const frames = Array(depth).fill(new Map()).concat(frame);
    if (fn.body.type !== 'BlockStatement') return this.#get(fn.body, frames);
    const end = this.#all(fn.body.body, frames);
    if (end && end.how !== 'return') return unknown('a jump out of a function');
    return end?.value;
  }
  #all(list, frames) {
    for (const s of list) {
      const end = this.#do(s, frames);
      if (end) return end;
    }
    return null;
  }
  #do(node, frames) {
    this.#tick();
    switch (node.type) {
      case 'EmptyStatement':
      case 'FunctionDeclaration':
        return null;
      case 'ExpressionStatement':
        this.#get(node.expression, frames);
        return null;
      case 'VariableDeclaration':
        for (const { id, init } of node.declarations) {
          if (id.type !== 'Identifier') return unknown('a pattern');
          if (init) this.#write(id, this.#get(init, frames), frames);
          else if (node.kind !== 'var') for (const x of targetsOf(id)) this.#write(x, undefined, frames);
        }
        return null;
      case 'BlockStatement':
        return this.#all(node.body, frames);
      case 'IfStatement': {
        const next = this.#get(node.test, frames) ? node.consequent : node.alternate;
        return next ? this.#do(next, frames) : null;
      }
      case 'ReturnStatement':
        return new Leave('return', node.argument ? this.#get(node.argument, frames) : undefined);
      case 'BreakStatement':
      case 'ContinueStatement':
        return node.label ? unknown('a jump to a label') : new Leave(node.type === 'BreakStatement' ? 'break' : 'next');
      case 'ForStatement':
        if (node.init?.type === 'VariableDeclaration') this.#do(node.init, frames);
        else if (node.init) this.#get(node.init, frames);
        return this.#loop(node, frames);
      case 'WhileStatement':
        return this.#loop(node, frames);
      case 'DoWhileStatement':
        return this.#loop(node, frames, true);
      default:
        return unknown(node.type);
    }
  }
  #loop({ test, update, body }, frames, isLate = false) {
    for (let n = 0; ; n++) {
      if (test && !(isLate && !n) && !this.#get(test, frames)) return null;
      const end = this.#do(body, frames);
      if (end?.how === 'break') return null;
      if (end?.how === 'return') return end;
      if (update) this.#get(update, frames);
    }
  }
}
function basic(v) {
  return isBasic(v) ? v : unknown('a list as an argument');
}
