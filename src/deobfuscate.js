// Turns obfuscated code back into code a person can read, step by step, until nothing changes any more. Every step
// keeps what the code does. What a step needs to be sure of and cannot find in the text comes from the recording:
// which functions decode texts, and what they gave.
import { openArguments, openMethods } from './closed-calls.js';
import { Constants, isPlain, nameNeeded, relayOf, VALUE_NAMES, written } from './constants.js';
import { chooseDecoders } from './decoder-choice.js';
import { keyOf } from './decoders.js';
import { Existing } from './existing.js';
import { arranging, machineryOf } from './machinery.js';
import { bare, endsWithLetter, Origins, Places, sameNodes } from './origins.js';
import { readable } from './readable.js';
import { isListed, listOf, Rewrite } from './rewrite.js';
import { isFunction, parse, scopesOf, walk } from './scopes.js';
import { BROWSER, isAlwaysThere } from './standard.js';
import { Failures, guarded, Steps } from './steps.js';
import { straighten } from './straighten.js';
import { takeApart } from './take-apart.js';
import { SmallRun, Unknown } from './small-run.js';
import { unflatten } from './unflatten.js';
import { unpack } from './unpack.js';

const NAME = /^[\p{ID_Start}$_][\p{ID_Continue}$]*$/u;
const CHECKS_ITSELF = '(((.+)+)+)+$';
const JUMP = /^(Return|Throw|Break|Continue)Statement$/;
const READING = /^(slice|join|indexOf|lastIndexOf|includes|concat|at|length)$/; // They leave a list as it is

// `var name = [1]` outside of a function gives no new variable: the page has one already, and that keeps its own value
// or makes a text of the new one.
const KEPT_BY_PAGE = new Set([...VALUE_NAMES, ...BROWSER, 'name', 'status', 'closed', 'opener', 'event', 'origin']);

class Round {
  constructor(text, state) {
    Object.assign(this, { text, state });
    this.scope = scopesOf(parse(text));
    this.nodes = [...this.scope.parents.keys()];
    this.change = new Rewrite(text, this.scope.parents, state.origins?.isOn);
    this.constants = new Constants(this.scope);
    // For the arguments of a decoder also through variables that never change.
    this.deep = new Constants(this.scope, (v) => this.valueOf(v));
    this.names = new Set(this.scope.variables.map((v) => v.name));
    this.existing = new Existing(this.scope);
    const isModule = this.scope.program.node.body.some((s) => /^(Import|Export)/.test(s.type));
    this.isAlone = state.isAlone || isModule;
    this.isLinked = false; // Whether a step changed several places that belong together
  }
  /** Whether the other scripts of the page see this variable. What it is called and that it is there has to stay. */
  isShared(variable) {
    return variable.isCaught || (variable.scope === this.scope.program && !this.isAlone);
  }
  /** The names that no variable of the script has, each with the place where it stands first. */
  get outside() {
    if (!this.outer) {
      this.outer = new Map();
      for (const [id, v] of this.scope.of) if (!v && !this.outer.has(id.name)) this.outer.set(id.name, id.start);
    }
    return this.outer;
  }
  // Whether a value can be written down: `undefined` is no longer the value where a variable is called so.
  canWrite(v) {
    const name = nameNeeded(v);
    return !name || (!this.scope.isOpen && !this.names.has(name));
  }
  // The only value a variable ever has, or null.
  valueOf(variable) {
    if (variable.kind === 'param' || variable.kind === 'catch' || variable.kind === 'import') return null;
    if (variable.kind === 'var' && variable.scope === this.scope.program && KEPT_BY_PAGE.has(variable.name))
      return null;
    if (!variable.writes.length) return variable.init;
    if (variable.init || variable.writes.length > 1) return null;
    const above = this.scope.parents.get(variable.writes[0]);
    return above.type === 'AssignmentExpression' && above.operator === '=' ? above.right : null;
  }
  // Whether the variable certainly has that value at the place `id`.
  exists(variable, id) {
    if (variable.kind === 'function') return true;
    const [first] = variable.init ? variable.declared : variable.writes;
    return this.existing.at(this.scope.parents.get(first), id);
  }
  /** Goes through a list of nodes or variables, and keeps where it is, for the note if a step fails there. */
  *each(list) {
    for (const x of list) {
      this.at = x.start ?? x.declared[0]?.start;
      yield x;
    }
  }
  // Whether what the variable begins with is its value there, and the page has none of its own under that name.
  keeps(variable, id) {
    return this.valueOf(variable) === variable.init && this.exists(variable, id);
  }
  count(what, n = 1) {
    this.state.counts[what] = (this.state.counts[what] ?? 0) + n;
  }
  replace(node, what, make) {
    if (this.change.set(node, make)) this.count(what);
  }
  tableOf(variable) {
    return variable && this.state.decoders.get(variable.name);
  }
  // The variable a node names.
  named(node) {
    return node?.type === 'Identifier' ? this.scope.of.get(node) : null;
  }
}

// Every variable gets a name of its own, so that code can move without a name meaning something else afterwards.
function nameApart({ scope, change }) {
  const taken = new Set([...scope.of].filter(([, v]) => !v).map(([id]) => id.name));
  // The steps after this one put these names into the code.
  for (const name of VALUE_NAMES) taken.add(name);
  for (const name of scope.program.names.keys()) taken.add(name);
  const names = new Map();
  for (const v of scope.variables) {
    if (v.scope === scope.program) continue;
    let { name } = v;
    for (let n = 2; taken.has(name); n++) name = `${v.name}_${n}`;
    taken.add(name);
    if (name !== v.name) names.set(v, name);
  }
  for (const [id, v] of scope.of) if (names.has(v)) change.set(id, () => names.get(v));
  return names;
}

function foldConstants(round) {
  const { change, constants, scope } = round;
  for (const node of round.each(round.nodes)) {
    const parent = scope.parents.get(node);
    if (node.type === 'Literal') {
      const isOdd = typeof node.value === 'string' ? /\\[xu]/.test(node.raw) : /^0[xob]/i.test(node.raw);
      // A directive counts by how it is written: '\x75se strict' is none.
      if (parent.directive !== undefined) continue;
      if (isOdd && !node.bigint && written(node.value) !== node.raw) change.set(node, () => written(node.value));
      continue;
    }
    const found = /^(Unary|Binary)Expression$/.test(node.type) && constants.get(node);
    if (found) {
      const text = written(found.v);
      // `-1e3` is finished too, though it would be written in another way.
      const isNegative = node.operator === '-' && typeof node.argument?.value === 'number';
      const isDone = isNegative || round.text.slice(node.start, node.end) === text;
      const isInside = parent && constants.get(parent) && /^(Unary|Binary)Expression$/.test(parent.type);
      if (isDone || isInside || !round.canWrite(found.v)) continue;
      round.replace(node, 'constants', () => (/^\w+$|^"/.test(text) ? text : `(${text})`));
    } else if (node.type === 'ConditionalExpression' && constants.get(node.test)) {
      const taken = constants.get(node.test).v ? node.consequent : node.alternate;
      round.replace(node, 'branches', () => chosen(round, node, taken));
    } else if (node.type === 'LogicalExpression' && constants.get(node.left)) {
      const { v } = constants.get(node.left);
      const goesOn = node.operator === '&&' ? v : node.operator === '||' ? !v : v === null || v === undefined;
      round.replace(node, 'branches', () => chosen(round, node, goesOn ? node.right : node.left));
    } else if (node.type === 'MemberExpression' && node.computed) {
      const key = constants.get(node.property)?.v;
      if (typeof key === 'string' && NAME.test(key))
        change.set(node, () => `${change.part(node.object)}${node.optional ? '?.' : '.'}${key}`);
    } else if (/^(Property|MethodDefinition|PropertyDefinition)$/.test(node.type)) nameKey(node, round);
  }
}

// What a choice always gives. The choice gave a value; its part alone can be more than that: `(true ? o.f : 0)()` calls
// without `this`, `(o.f)()` with it. The same goes for eval, `typeof` of a name that nobody declares, and `delete`.
function chosen({ scope, change }, node, taken) {
  const parent = scope.parents.get(node);
  const isCalled = parent.callee === node ? parent.type === 'CallExpression' : parent.tag === node;
  const isPlainName = taken.type === 'Identifier' && !change.has(taken);
  const isWhole =
    (isCalled && !isFunction(taken) && !(isPlainName && taken.name !== 'eval')) ||
    (parent.operator === 'typeof' && !(isPlainName && scope.of.get(taken))) ||
    parent.operator === 'delete';
  return `(${isWhole ? '0, ' : ''}${change.of(taken)})`;
}

// `{ 'a': 1, ['b']: 2 }` as `{ a: 1, b: 2 }`.
const SPECIAL = /^(__proto__|constructor|prototype)$/; // They mean something else without brackets
function nameKey(node, { change, constants }) {
  const key = constants.get(node.key)?.v;
  if (typeof key !== 'string' || !NAME.test(key) || (node.computed && SPECIAL.test(key))) return;
  if (!node.computed && node.key.type !== 'Literal') return;
  change.set(node.key, () => key);
  if (!node.computed) return;
  // `get['a']() {}` is `get a() {}`.
  const apart = (_, name, at, text) => (endsWithLetter(text.slice(0, at)) ? ` ${name}` : name);
  change.set(node, () => change.inside(node).replace(/\[\s*([^\s\]]+)\s*\]/, apart));
}

// `decode(187)` becomes the text it gave when the script ran.
function putTexts(round) {
  const { scope, change, deep, state } = round;
  const apart = arranging(scope, new Set(state.decoders.keys()));
  for (const node of round.each(round.nodes)) {
    if (node.type !== 'CallExpression') continue;
    const table = round.tableOf(round.named(node.callee));
    if (!table || apart.some((s) => s.start <= node.start && node.end <= s.end)) continue;
    const given = node.arguments.map((a) => deep.get(a));
    if (given.some((a) => !a)) continue;
    const values = given.map((a) => a.v);
    if (table.isCounting && values.length < table.params) {
      state.unsure.add(node.callee.name);
      continue;
    }
    while (values.length < table.params) values.push(undefined);
    const key = keyOf(values);
    if (table.texts.has(key)) round.replace(node, 'texts', () => written(table.texts.get(key)));
    else state.wanted.set(`${node.callee.name} ${key}`, { name: node.callee.name, key });
  }
  // `const d = decode;` only gives it another name.
  for (const v of round.each(scope.variables)) {
    const value = round.valueOf(v);
    if (!round.tableOf(round.named(value)) || state.decoders.has(v.name)) continue;
    for (const id of v.refs) if (!v.writes.includes(id)) change.set(id, () => value.name);
    state.spent.add(v.name);
  }
}

// `decode(921345, 189, 7)`, where the function needs nothing but these numbers and a constant text, is worked out from
// the text alone. What src/small-run.js cannot tell for certain stays.
function workOutTexts(round) {
  const { scope, constants, state } = round;
  const run = new SmallRun(scope, constants, (variable, id) => round.keeps(variable, id));
  const failed = new Set();
  for (const node of round.each(round.nodes)) {
    if (node.type !== 'CallExpression' || !node.arguments.length || round.change.has(node)) continue;
    const v = round.named(node.callee);
    if (!v || !isFunction(v.init) || failed.has(v) || state.decoders.has(v.name)) continue;
    if (!node.arguments.every((x) => typeof constants.get(x)?.v === 'number')) continue;
    try {
      const value = run.value(node, new Map());
      if (typeof value === 'string') round.replace(node, 'texts', () => written(value));
      else failed.add(v);
    } catch (e) {
      if (!(e instanceof Unknown)) throw e;
      failed.add(v);
    }
  }
}

// Numbers, texts and small functions that stand in an object or a list are put where they are used.
function putParts(round) {
  const { scope, change, constants, state } = round;
  for (const v of round.each(scope.variables)) {
    const value = round.valueOf(v);
    const parts = value && partsOf(value, constants);
    if (!parts) continue;
    const isList = value.type === 'ArrayExpression';
    const places = v.refs.filter((id) => !v.writes.includes(id)).map((id) => ({ id, at: scope.parents.get(id) }));
    if (
      !places.every(({ id, at }) =>
        isRead(id, at, scope.parents.get(at), { constants, isList, parents: scope.parents }),
      )
    )
      continue;
    let used = 0;
    for (const { id, at } of places) {
      const key = at.computed ? constants.get(at.property)?.v : at.property.name;
      const part = parts.get(String(key));
      if (key === undefined || !part || !round.exists(v, id)) continue;
      if (round.isShared(v) && functionOf(id, scope.parents).type !== 'Program') (state.unwatched ??= new Set()).add(v.name); // prettier-ignore
      const call = scope.parents.get(at);
      const isCalled = call.type === 'CallExpression' && call.callee === at;
      if (isFunction(part)) {
        if (isCalled && putCall(round, call, part)) used++;
      } else if (!isCalled || part.type === 'Identifier') {
        used++;
        round.replace(at, 'parts', () => `(${bare(change.of(part))})`); // It stands for the place that uses it
      }
    }
    if (used) state.spent.add(v.name);
  }
}
// What an object or a list holds under each key, if all of it is simple.
function partsOf(node, constants) {
  const parts = new Map();
  if (node.type === 'ArrayExpression') {
    if (!node.elements.length || !node.elements.every((x) => x && constants.get(x))) return null;
    node.elements.forEach((x, n) => parts.set(String(n), x));
    return parts;
  }
  if (node.type !== 'ObjectExpression' || !node.properties.length) return null;
  for (const p of node.properties) {
    if (p.type !== 'Property' || p.kind !== 'init' || p.method) return null;
    const key = p.computed ? constants.get(p.key)?.v : (p.key.name ?? p.key.value);
    if (key === undefined || key === '__proto__') return null;
    if (constants.get(p.value) || relayOf(p.value)) parts.set(String(key), p.value);
    else if (!isStill(p.value)) return null;
    else parts.delete(String(key));
  }
  return parts;
}
// Not simple yet, but it cannot change the object either: a call of a decoder that is not known, a part of another one.
const isStill = (node) =>
  ['CallExpression', 'BinaryExpression', 'MemberExpression', 'Identifier'].includes(node.type) &&
  ![...walk(node)].some((x) => /Function|Assignment|Update|Object|Array/.test(x.type));
// Whether an object is only looked into here.
function isRead(id, at, above, { constants, isList, parents }) {
  if (at?.type !== 'MemberExpression' || at.object !== id) return false;
  if (above.type === 'AssignmentExpression' && above.left === at) return false;
  if (above.type === 'UpdateExpression' || (above.type === 'UnaryExpression' && above.operator === 'delete'))
    return false;
  if (/Pattern|RestElement|For(In|Of)/.test(above.type) && above.right !== at) return false;
  if (above.type === 'Property' && parents.get(above).type === 'ObjectPattern' && above.value === at) return false;
  if (above.type !== 'CallExpression' || above.callee !== at) return true;
  const key = at.computed ? constants.get(at.property)?.v : at.property.name;
  return key === undefined ? !isList : READING.test(key) || !(key in []);
}
// `add(x, 3)` becomes `x + 3` for a function that only does that.
function putCall(round, call, fn) {
  const { change, scope } = round;
  const relay = relayOf(fn);
  if (!relay || call.optional || call.arguments.some((a) => a.type === 'SpreadElement')) return false;
  const { params, body } = relay;
  if (call.arguments.length !== params.length) return false;
  // `a && b` may leave out b, but a call works out all arguments first.
  if (body.type === 'LogicalExpression' && !call.arguments.slice(1).every(isPlain)) return false;
  const given = new Map(params.map((p, n) => [p.name, call.arguments[n]]));
  const owned = new Set(params.map((p) => scope.of.get(p)));
  const text = (node) => {
    if (node.type === 'Identifier' && owned.has(scope.of.get(node))) {
      const argument = given.get(node.name);
      const inner = change.of(argument);
      // A method that is called through its object would get that object as `this`.
      const isCallee = scope.parents.get(node).callee === node && argument.type === 'MemberExpression';
      return isCallee ? `(0, ${inner})` : `(${inner})`;
    }
    let out = '';
    let { start: at } = node;
    for (const x of [node.left, node.right, node.object, node.property, node.callee, ...(node.arguments ?? [])]) {
      if (!x || x.start < at) continue;
      out += round.text.slice(at, x.start) + text(x);
      at = x.end;
    }
    return out + round.text.slice(at, node.end);
  };
  round.replace(call, 'relays', () => `(${text(body)})`);
  return true;
}
// A function around a decoder that only changes the numbers it is given.
function putWrappers(round) {
  const { scope, state } = round;
  for (const v of round.each(scope.variables)) {
    const fn = round.valueOf(v);
    const relay = fn && relayOf(fn);
    if (relay?.body.type !== 'CallExpression' || !round.tableOf(round.named(relay.body.callee))) continue;
    if (state.decoders.has(v.name)) state.decoders.delete(v.name);
    for (const id of v.refs) {
      const call = scope.parents.get(id);
      if (call.type !== 'CallExpression' || call.callee !== id || !round.exists(v, id)) continue;
      if (putCall(round, call, fn)) state.spent.add(v.name);
    }
  }
}

// `(function (g) { g.a })({ get a() { return window; } })` uses names of the page through an object.
function putGetters(round) {
  const { scope, change } = round;
  for (const v of round.each(scope.variables)) {
    const fn = v.kind === 'param' && !v.writes.length && v.at;
    const call = fn && scope.parents.get(fn);
    if (call?.type !== 'CallExpression' || call.callee !== fn || fn.params.length !== 1) continue;
    const [given] = call.arguments;
    if (given?.type !== 'ObjectExpression' || !given.properties.length) continue;
    const names = new Map(given.properties.map((p) => [String(p.key.name ?? p.key.value), nameIn(p, scope)]));
    const places = v.refs.map((id) => scope.parents.get(id));
    if (![...names.values()].every(Boolean) || !places.every((at, n) => at.object === v.refs[n])) continue;
    const keyOf = (at) => (at.computed ? round.constants.get(at.property)?.v : at.property.name);
    const about = { constants: round.constants, isList: false, parents: scope.parents };
    const isValue = (at, n) => {
      const above = scope.parents.get(at);
      // A call gives the object as `this`. The type of a name that is not there is no error, unlike its value.
      if (above.callee === at || above.tag === at) return false;
      if (above.operator === 'typeof' && !isAlwaysThere(names.get(keyOf(at)))) return false;
      return isRead(v.refs[n], at, above, about);
    };
    if (!places.every((at, n) => names.has(keyOf(at)) && isValue(at, n))) continue;
    // The function gets the object in these ways too.
    const isKnown = [...walk(fn)].some((x) => x.type === 'Identifier' && x.name === 'arguments');
    if (isKnown || scope.variables.some((w) => w.at === fn && w.kind === 'name' && w.refs.length)) continue;
    // What another step changed in this round is looked at again in the next one.
    if ([given, fn.params[0], ...places].some((x) => change.has(x))) continue;
    for (const at of places) round.replace(at, 'parts', () => names.get(keyOf(at)));
    change.set(given, () => '');
    change.set(fn.params[0], () => '');
    round.isLinked = true;
  }
}
function nameIn(p, scope) {
  const [s, ...more] = p.kind === 'get' && !p.computed ? p.value.body.body : [];
  const isName = s?.type === 'ReturnStatement' && !more.length && scope.of.get(s.argument) === null;
  return isName ? s.argument.name : null;
}

// A function that does nothing, also one that first replaces itself by an empty one.
function isNothing(variable) {
  const fn = variable?.init;
  if (!isFunction(fn) || fn.body.type !== 'BlockStatement') return false;
  if (fn.params.some((p) => p.type !== 'Identifier')) return false; // A default or a pattern can do something
  const { body } = fn.body;
  if (!variable.writes.every((id) => id.start > fn.start && id.end < fn.end)) return false;
  if (!body.length) return true;
  const e = body.length === 1 && body[0].expression;
  return (
    e?.type === 'AssignmentExpression' &&
    e.left.name === variable.name &&
    isFunction(e.right) &&
    e.right.body.type === 'BlockStatement' &&
    !e.right.body.body.length
  );
}
const hasOwnNames = (block) =>
  block.body.some(
    (s) => (s.type === 'VariableDeclaration' && s.kind !== 'var') || /^(Class|Function)Decl/.test(s.type),
  );

// `f(a = 1, b = 2)`, `a, b` and `x && y()` as the statements they stand for.
function splitStatements(round) {
  const { change, scope, state, constants } = round;
  const { parents } = scope;
  for (const node of round.each(round.nodes)) {
    const parent = parents.get(node);
    const e = node.type === 'ExpressionStatement' && node.expression;
    if (e) {
      const list = (nodes) => () => nodes.map((x) => change.statement(x)).join('\n');
      const callee = e.type === 'CallExpression' && round.named(e.callee);
      if (e.type === 'SequenceExpression') change.put(node, list(e.expressions));
      else if (callee && isNothing(callee) && !e.arguments.some((a) => a.type === 'SpreadElement')) {
        change.put(node, list(e.arguments));
        state.spent.add(callee.name);
      } else if (e.type === 'ConditionalExpression')
        change.put(node, () => `if (${change.of(e.test)}) {${change.statement(e.consequent)}} else {${change.statement(e.alternate)}}`); // prettier-ignore
      else if (e.type === 'LogicalExpression' && e.operator !== '??')
        change.put(node, () => `if (${e.operator === '||' ? '!' : ''}(${change.of(e.left)})) {${change.statement(e.right)}}`); // prettier-ignore
      else if (constants.get(e) && node.directive === undefined) change.put(node, () => '');
    } else if (/^(Return|Throw|If|Switch)Statement$/.test(node.type)) {
      const place = { ReturnStatement: 'argument', ThrowStatement: 'argument', SwitchStatement: 'discriminant' };
      const s = node[place[node.type] ?? 'test'];
      if (s?.type === 'SequenceExpression' && !change.has(s)) {
        change.put(node, () => {
          const [last, ...first] = s.expressions.toReversed();
          change.set(s, () => `(${change.of(last)})`);
          return `${first
            .toReversed()
            .map((x) => change.statement(x))
            .join('\n')}\n${change.inside(node)}`;
        });
      } else if (node.type === 'IfStatement' && constants.get(node.test)) {
        const [taken, left] = constants.get(node.test).v
          ? [node.consequent, node.alternate]
          : [node.alternate, node.consequent];
        change.put(node, () => `${keptOf(left, round)}${taken ? change.of(taken) : ''}`);
        round.count('branches');
      }
    } else if (node.type === 'VariableDeclaration' && node.declarations.length > 1 && isListed(node, parent))
      change.put(node, () => node.declarations.map((d) => `${node.kind} ${change.of(d)};`).join('\n'));
    else if (node.type === 'BlockStatement' && isListed(node, parent) && !hasOwnNames(node))
      change.put(node, () => node.body.map((s) => change.of(s)).join('\n'));
    const other = node.type === 'IfStatement' && node.alternate;
    if (other?.type === 'BlockStatement' && other.body.length === 1 && other.body[0].type === 'IfStatement')
      // What replaces that `if` in this round can be several statements, and then the brackets are needed.
      change.set(other, () => (change.has(other.body[0]) ? change.inside(other) : ` ${change.of(other.body[0])}`));
    const list = listOf(node);
    const end = list?.findIndex((s) => JUMP.test(s.type)) ?? -1;
    if (end < 0) continue;
    for (const s of list.slice(end + 1)) {
      if (/^(FunctionDeclaration|EmptyStatement)$/.test(s.type) || (s.type === 'VariableDeclaration' && isBare(s))) continue; // prettier-ignore
      change.put(s, () => keptOf(s, round));
      round.count('branches');
    }
  }
}
const isBare = (s) => s.kind === 'var' && s.declarations.every((d) => !d.init);
// The variables that a statement declares for the code around it. They exist also when it never runs.
function keptOf(node, round) {
  if (!node) return '';
  const { scope } = round;
  const names = scope.variables.filter(
    (v) =>
      (v.kind === 'var' || v.kind === 'function') &&
      v.declared.every((d) => d.start >= node.start && d.end <= node.end) &&
      !(v.scope.node.start >= node.start && v.scope.node.end <= node.end) &&
      (round.isShared(v) || v.refs.some((d) => d.start < node.start || d.end > node.end)),
  );
  return names.length ? `var ${names.map((v) => v.name).join(', ')};` : '';
}

// `var a; ... a = 1;` declares the variable where it gets its first value.
function declareLate(round) {
  const { scope, change } = round;
  for (const v of round.each(scope.variables)) {
    if (v.kind !== 'var' || v.init || v.declared.length > 1 || !v.writes.length) continue;
    const list = scope.parents.get(v.at);
    if (list.declarations.length > 1 || !isListed(list, scope.parents.get(list))) continue;
    const [first] = v.writes.toSorted((a, b) => a.start - b.start);
    const e = scope.parents.get(first);
    const s = scope.parents.get(e);
    const isFirst = v.refs.every((id) => id.start >= first.start);
    const isSame = functionOf(first, scope.parents) === v.scope.node;
    if (!isFirst || !isSame || e.type !== 'AssignmentExpression' || e.operator !== '=' || e.left !== first) continue;
    if (s.type !== 'ExpressionStatement' || !isListed(s, scope.parents.get(s)) || change.has(s)) continue;
    // What another step makes of the code around it in this round can be nothing, and the variable would be gone.
    if (isInChange(s, round)) continue;
    if (!change.put(list, () => '')) continue;
    change.put(s, () => `var ${v.name} = (${change.of(e.right)});`);
  }
}
function isInChange(node, { change, scope }) {
  let x = scope.parents.get(node);
  while (x && !change.has(x)) x = scope.parents.get(x);
  return !!x;
}
function functionOf(node, parents) {
  let x = parents.get(node);
  while (x && !isFunction(x) && x.type !== 'Program' && x.type !== 'StaticBlock') x = parents.get(x);
  return x;
}

// `var a; if (!a) { a = 1; }`: where a variable is asked for the first time it holds nothing yet.
function answerFirst(round) {
  const { scope, change } = round;
  for (const v of round.each(scope.variables)) {
    if (v.kind !== 'var' || v.init || v.declared.length > 1 || v.scope === scope.program) continue;
    const body = listOf(v.scope.node.body);
    const first = body?.find((s) => v.refs.some((id) => id.start >= s.start && id.end <= s.end));
    const isAsked = first?.type === 'IfStatement' && !first.alternate && first.test.operator === '!';
    if (isAsked && scope.of.get(first.test.argument) === v) change.put(first, () => change.of(first.consequent));
  }
}
// A last parameter that no call ever gives is a variable: `function f(a, b) { if (!b) { b = 1; } }`, called as `f(1)`.
function dropParams(round) {
  const { scope, change } = round;
  const { parents } = scope;
  for (const v of round.each(scope.variables)) {
    const { at: fn } = v;
    if (v.kind !== 'function' || v.writes.length || v.declared.length > 1 || !fn.params.length) continue;
    if (round.isShared(v)) continue; // Another script could give all of them
    const calls = v.refs.map((id) => parents.get(id));
    if (!calls.length || !calls.every((c, n) => c.type === 'CallExpression' && c.callee === v.refs[n])) continue;
    if (calls.some((c) => c.arguments.some((a) => a.type === 'SpreadElement'))) continue;
    const last = fn.params.at(-1);
    if (last.type !== 'Identifier' || calls.some((c) => c.arguments.length >= fn.params.length)) continue;
    if ([...walk(fn)].some((x) => x.type === 'Identifier' && x.name === 'arguments')) continue;
    const { body } = fn.body;
    if (change.has(fn) || change.has(fn.body)) continue;
    change.set(fn, () => {
      const names = fn.params.slice(0, -1).map((p) => change.of(p));
      const kind = `${fn.async ? 'async ' : ''}function${fn.generator ? '*' : ''}`;
      return `${kind} ${fn.id.name}(${names}) {\nvar ${last.name};${body.map((s) => change.of(s)).join('\n')}}`;
    });
    round.count('removed');
  }
}
// A function inside of another one that nothing there uses.
function dropUnused(round) {
  const { scope, change } = round;
  for (const v of round.each(scope.variables)) {
    if (
      v.kind === 'var' &&
      v.scope !== scope.program &&
      !v.writes.length &&
      !v.refs.length &&
      v.declared.length === 1
    ) {
      const list = scope.parents.get(v.at);
      const canGo = list.declarations.length === 1 && isListed(list, scope.parents.get(list));
      if (v.at.id.type !== 'Identifier') continue; // A pattern reads, and can throw
      if (canGo && (!v.init || isFunction(v.init)) && change.put(list, () => '')) round.count('removed');
      continue;
    }
    if (v.kind !== 'function' || v.scope === scope.program || v.declared.length > 1) continue;
    if (!v.refs.every((id) => v.at.start <= id.start && id.end <= v.at.end)) continue;
    if (change.put(v.at, () => '')) round.count('removed');
  }
}
// What nothing uses any more because its parts were put elsewhere.
function dropSpent(round) {
  const { scope, change, state } = round;
  for (const v of round.each(scope.variables)) {
    if (!state.spent.has(v.name) || round.isShared(v)) continue;
    const isInside = (id) => id.start >= v.at.start && id.end <= v.at.end;
    if (!v.refs.every(isInside) || v.declared.length > 1) continue;
    if (v.kind === 'function') change.put(v.at, () => '');
    else {
      const list = scope.parents.get(v.at);
      const isName = v.at.id?.type === 'Identifier';
      const canGo = isName && list.type === 'VariableDeclaration' && list.declarations.length === 1;
      if (!canGo || !isListed(list, scope.parents.get(list)) || !isHarmless(v.init, round)) continue;
      change.put(list, () => '');
    }
    round.count('removed');
  }
}
const isHarmless = (node, round) =>
  isPlain(node) ||
  (node.type === 'ObjectExpression' && !!partsOf(node, round.constants)) ||
  (node.type === 'CallExpression' && node.callee.property?.name === 'split' && isPlain(node.callee.object));

const STEPS = [
  foldConstants,
  putTexts,
  workOutTexts,
  putParts,
  putGetters,
  putWrappers,
  straighten,
  takeApart,
  openArguments,
  openMethods,
  unflatten,
  splitStatements,
  answerFirst,
  declareLate,
  dropSpent,
  dropParams,
  dropUnused,
];
/** The names of all steps, as the option `only` of deobfuscate() takes them. */
export const STEP_NAMES = STEPS.map((step) => step.name);
const CAREFUL = [foldConstants, putTexts, unflatten, splitStatements];

// Reads a script that was made here out of that of the round `before`. A fault in it is one of the step that made it.
function roundOf(text, state, before = null) {
  let round;
  try {
    round = new Round(text, state);
  } catch (error) {
    if (error instanceof SyntaxError) Object.assign(error, { fault: 'its result was no script', at: error.cause?.pos });
    throw error;
  }
  const fault = 'its result read a variable that it had removed';
  for (const [name, at] of before ? round.outside : [])
    if (!before.outside.has(name) && !VALUE_NAMES.includes(name)) throw Object.assign(new Error(fault), { fault, at });
  return round;
}

// `_0x3f2a` says nothing; `v7`, `fn2` and `p1` are at least short.
function nameShort(round) {
  const { scope, change } = round;
  const taken = new Set([...scope.of].map(([id]) => id.name));
  const counts = {};
  for (const v of scope.variables) {
    if (!/^_0x[\da-f]+(_\d+)?$/.test(v.name) || round.isShared(v)) continue;
    const kind = isFunction(v.init) ? 'fn' : v.kind === 'param' ? 'p' : 'v';
    let name;
    do name = `${kind}${(counts[kind] = (counts[kind] ?? 0) + 1)}`;
    while (taken.has(name));
    for (const id of [...v.declared, ...v.refs]) change.set(id, () => name);
  }
}

// { code, counts, notes, decoders }. `tables`: from src/decoders.js, for a script that began at the same position.
// `decode(program, calls)` runs the part of the script that decodes, for calls that never happened, and gives a list
// of texts.
/**
 * `places`: also say where each part of the readable code comes from, as `places` of src/origins.js. `more`: further
 * steps, for the test of what happens when one fails. `isAlone`: no other script reads what this one declares.
 * `only`: the names of the steps to do, so that a test can try each one alone.
 */
export async function deobfuscate(source, options = {}) {
  const { tables = [], decode, places = false, more = [], isAlone = false, only = STEP_NAMES } = options;
  const state = {
    isAlone,
    decoders: new Map(),
    wanted: new Map(),
    spent: new Set(),
    unsure: new Set(),
    counts: {},
    notes: [],
  };
  state.failures = new Failures(state);
  state.origins = new Origins(source, places);
  const guard = (name, work, other) => guarded(state, name, work, other);
  const { text, layers, whereIs } = await guard(
    'unpack',
    () => {
      const made = unpack(source);
      if (made.layers) roundOf(made.text, state);
      return made;
    },
    () => ({ text: source, layers: 0, whereIs: (at) => at }),
  );
  if (layers) state.counts.unpacked = layers;
  state.origins = new Origins(text, places);
  const first = new Round(text, state);
  const isOpen = first.scope.isOpen;
  if (isOpen) state.notes.push('eval or with can see the variables, so none was moved, renamed or removed');
  const begun = await guard(
    'nameApart',
    () => {
      const renamed = isOpen ? new Map() : nameApart(first);
      return { renamed, named: roundOf(state.origins.take(first.change.of(first.scope.ast)), state, first).text };
    },
    () => null,
  );
  // Without names of their own nothing can be moved.
  let now = begun ? await cleaned(first, begun, { state, guard, tables, decode, whereIs, more, only }) : text;
  for (const name of state.unsure)
    state.notes.push(`${name} can tell how many arguments it got, so calls with fewer were left as they are`);
  if (state.wanted.size) state.notes.push(`${state.wanted.size} calls of a decoder never ran and are not decoded`);
  if (state.counts.unflattened)
    state.notes.push(
      'flattened loops were opened from the text alone: the code was not run to see that it does the same (check_readable does that)',
    );
  if (state.left)
    state.notes.push(`${state.left} statements of flattened loops were left out, because no state leads to them`);
  if (state.calledHere)
    state.notes.push(`taken to be called from this script only: ${[...state.calledHere].slice(0, 20).join(', ')}`);
  if (state.unwatched)
    state.notes.push(`values of ${state.unwatched.size} global variables stand in functions now: taken that no other script changes these variables`); // prettier-ignore
  if (now.includes(CHECKS_ITSELF)) state.notes.push('it checks its own text and would hang after a change');
  if (!isOpen && begun)
    now = await guard(
      'nameShort',
      () => {
        const last = new Round(now, state);
        nameShort(last);
        return roundOf(state.origins.take(last.change.of(last.scope.ast)), state, last).text;
      },
      () => now,
    );
  const { code } = await readable(now);
  const nodes = state.origins.isOn
    ? await guard(
        'sameNodes',
        () => sameNodes(now, code),
        () => null,
      )
    : null;
  const made = nodes && new Places({ original: text, readable: code, nodes, pieces: state.origins.pieces });
  return {
    ...(places && { places: made }),
    code,
    counts: state.counts,
    notes: [...state.failures.notes, ...state.notes],
    decoders: [...state.decoders.keys()],
  };
}

// All rounds, and what the decoders need between them. `named`: the script in which each variable has its own name.
async function cleaned(first, { renamed, named }, { state, guard, tables, decode, whereIs, more, only }) {
  const { isOpen } = first.scope;
  const chosen = await guard(
    'chooseDecoders',
    () => chooseDecoders(first, whereIs, tables),
    () => ({ decoders: new Map(), notes: [] }),
  );
  state.notes.push(...chosen.notes);
  for (const [v, decoder] of chosen.decoders) state.decoders.set(renamed.get(v) ?? v.name, decoder);
  const machinery = (code) => {
    const round = new Round(code, state);
    const { scope, change } = round;
    // The global ones go to the end of the script, see unusedLast().
    const canGo = (s) => round.isAlone || scope.parents.get(s) !== scope.program.node;
    return machineryOf(scope, code, new Set(state.decoders.keys()), { piece: (...at) => change.piece(...at), canGo });
  };
  const none = () => null;
  const apart = state.decoders.size ? await guard('machinery', () => machinery(named), none) : null;
  if (apart?.reads.length)
    state.notes.push(`the decoders also read ${apart.reads.join(', ')}: in another run the texts could be others`);
  await guard('countArguments', () => countArguments(apart, state, decode), none);
  // The variables of a function that was copied have the names of the first one.
  const settle = (code) => {
    if (!state.isCopied) return code;
    state.isCopied = false;
    const copied = roundOf(code, state);
    nameApart(copied);
    return state.origins.take(copied.change.of(copied.scope.ast));
  };
  const run = new Steps((code, before) => roundOf(code, state, before), state, settle);
  const steps = [...(isOpen ? CAREFUL : STEPS).filter((step) => only.includes(step.name)), ...more];
  let now = run.rounds(named, steps);
  if (isOpen) return now;
  if (state.decoders.size) {
    const canDecode = apart && state.wanted.size && decode;
    if (canDecode && (await guard('decodeRest', () => decodeRest(apart, state, decode), none)))
      now = run.rounds(now, steps);
    const made = await guard(
      'machinery',
      () => {
        const { rest, removed } = machinery(now);
        return removed ? { removed, text: roundOf(state.origins.take(rest), state, new Round(now, state)).text } : null;
      },
      none,
    );
    if (made) {
      now = run.rounds(made.text, steps);
      state.counts.removed = (state.counts.removed ?? 0) + made.removed;
    }
  }
  return guard(
    'unusedLast',
    () => roundOf(unusedLast(now, state), state, new Round(now, state)).text,
    () => now,
  );
}

// Functions that nothing in the script uses go to the end, with all that only they use, and so do its decoders. Another
// script could still call them, so they are not removed. Variables stay where they are: while this script runs, it can
// call another one that reads them.
function unusedLast(text, state) {
  const round = new Round(text, state);
  const { scope, change } = round;
  const piece = (start, end) => change.piece(start, end);
  const isUnused = (v) => v.refs.every((id) => v.at.start <= id.start && id.end <= v.at.end);
  // A second name of a decoder goes with it.
  const isSecond = (v) => isUnused(v) && round.tableOf(round.named(round.valueOf(v)));
  const globals = scope.variables.filter((v) => v.scope === scope.program);
  const decoders = globals.filter((v) => state.decoders.has(v.name) || isSecond(v)).map((v) => v.name);
  const lonely = globals
    .filter((v) => v.kind === 'function' && isUnused(v) && !decoders.includes(v.name))
    .map((v) => v.name);
  const left = globals.filter((v) => v.kind !== 'function' && state.spent.has(v.name) && round.isShared(v) && isUnused(v) && !decoders.includes(v.name)); // prettier-ignore
  if (left.length) state.notes.push(`${left.length} global variables are not used by this script any more, but another script could read them`); // prettier-ignore
  const all = [...lonely, ...(round.isAlone ? [] : decoders)];
  if (!all.length) return text;
  const alone = decoders.length ? machineryOf(scope, text, new Set(decoders), { piece }) : null;
  if (alone?.taken && bare(alone.taken).includes(CHECKS_ITSELF)) {
    state.notes.push('the decoders were removed, because they check their own text and would hang after a change: another script that uses them no longer finds them'); // prettier-ignore
    return state.origins.take(alone.rest);
  }
  const { rest, taken } = machineryOf(scope, text, new Set(all), { piece });
  if (!taken || !bare(rest).replace(/[\s;]/g, '')) return text;
  if (lonely.length) state.notes.push(`${lonely.length} functions are not used by this script and stand at its end`);
  if (alone?.taken && !round.isAlone) state.notes.push('the decoders stand at its end as well, because another script could use them'); // prettier-ignore
  return state.origins.take(`${rest}\n\n// Nothing in this script uses what follows.\n${taken}`);
}

// Whether decoders that use `arguments` give the same when the last arguments are missing as when they are undefined.
// In the recording both look alike, so the decoders are asked both ways.
async function countArguments(apart, { decoders }, decode) {
  if (!apart?.program || !decode) return;
  for (const [name, d] of decoders) {
    const short = [...d.texts.keys()].filter((key) => /[[,]undefined\]$/.test(key)).slice(0, 20);
    if (!d.isCounting || !short.length || !apart.program.names.has(name)) continue;
    const keys = short.flatMap((key) => [key, key.replace(/(,?undefined)+\]$/, ']')]);
    const texts = await decode(apart.program.code, keys.map((key) => ({ name, key }))); // prettier-ignore
    d.isCounting = !texts || keys.some((_, n) => texts[n] === null || texts[n] !== d.texts.get(short[n >> 1]));
  }
}

// Lets the decoders themselves work out what is missing. What they gave in the recording has to come out again.
async function decodeRest({ program }, { decoders, wanted, notes, counts }, decode) {
  if (!program) return false;
  const known = [...decoders].flatMap(([name, d]) =>
    [...d.texts]
      .filter(() => program.names.has(name))
      .slice(0, 20)
      .map(([key, text]) => ({ name, key, text })),
  );
  const open = [...wanted.values()].filter((w) => program.names.has(w.name));
  const texts = await decode(program.code, [...known, ...open]);
  if (!texts || known.some((k, n) => texts[n] !== k.text)) {
    notes.push('the decoders alone gave other texts than in the recording, so only recorded texts are used');
    return false;
  }
  let found = 0;
  for (const [n, { name, key }] of open.entries()) {
    const text = texts[known.length + n];
    if (typeof text !== 'string') continue;
    decoders.get(name).texts.set(key, text);
    found++;
  }
  counts.decoded_apart = found;
  return found > 0;
}
