// The state of a loop can come to its function in a roundabout way: as an entry of a list in the arguments, kept in an
// object that is a part of another one, through a function that is a property. js-confuser does so for a function
// inside of a flattened one. Where all calls of a function are known, such arguments become parameters and variables of
// their own. This is only done for functions with a loop that is still closed, and for those that call them.
import { isListed, listOf } from './rewrite.js';
import { isFunction, walk } from './scopes.js';
import { SmallRun, Unknown } from './small-run.js';

const LOOP = /^(For|While|DoWhile)Statement$/;
const PLAIN_KEY = (key) => !(key in Object.prototype);

export function openArguments(round) {
  const calls = new ClosedCalls(round);
  for (const v of round.each(calls.wanted)) calls.openParameters(v);
}
export function openMethods(round) {
  const calls = new ClosedCalls(round);
  for (const v of round.each(calls.wanted)) calls.putRelaysOf(v);
}

class ClosedCalls {
  #closed = new Map();
  constructor(round) {
    Object.assign(this, { round, scope: round.scope, change: round.change });
    this.run = new SmallRun(this.scope, round.constants, (variable, id) => round.keeps(variable, id));
    this.wanted = this.#wanted();
  }
  // Functions whose loop asks a part of a parameter, and the functions that call these.
  #wanted() {
    const { scope, round } = this;
    if (scope.isOpen) return [];
    const functions = scope.variables.filter((v) => this.callsOf(v));
    const byNode = new Map(functions.map((v) => [v.at, v]));
    const found = new Set();
    for (const loop of round.nodes) {
      if (!LOOP.test(loop.type) || !loop.test) continue;
      const home = this.#homeOf(loop);
      if (byNode.has(home) && [...walk(loop.test)].some((x) => this.#isPart(x, home))) found.add(byNode.get(home));
    }
    for (const v of found) {
      for (const { node } of this.callsOf(v))
        for (let home = this.#homeOf(node); home; home = this.#homeOf(home))
          if (byNode.has(home)) found.add(byNode.get(home));
    }
    return [...found];
  }
  // `a.b` where a is a parameter or a variable of that function, or a variable that `[a] = list` took out of one.
  #isPart(x, home) {
    if (x.type === 'Identifier') return !!this.scope.of.get(x)?.writes.some((id) => this.#isTakenOut(id, home));
    const v = x.type === 'MemberExpression' && x.object.type === 'Identifier' ? this.scope.of.get(x.object) : null;
    return !!v && (v.kind === 'param' ? v.at === home : v.scope.node === home || this.#homeOf(v.scope.node) === home);
  }
  #isTakenOut(id, home) {
    const { parents, of } = this.scope;
    const above = parents.get(id);
    const pattern = above.type === 'AssignmentPattern' ? parents.get(above) : above;
    const taken = pattern.type === 'ArrayPattern' ? parents.get(pattern) : null;
    const list = taken?.type === 'AssignmentExpression' && taken.right.type === 'Identifier' && of.get(taken.right);
    return !!list && list.kind === 'param' && list.at === home;
  }
  #homeOf(node) {
    let x = this.scope.parents.get(node);
    while (x && !isFunction(x)) x = this.scope.parents.get(x);
    return x;
  }
  /** All calls of a function that is only ever called, as { node, arguments }, or null when there could be others. */
  callsOf(v) {
    if (!this.#closed.has(v)) this.#closed.set(v, this.#look(v));
    return this.#closed.get(v);
  }
  #look(v) {
    const { round, scope } = this;
    if (v.kind !== 'function' || v.writes.length || v.declared.length !== 1 || round.isShared(v)) return null;
    if (v.at.type !== 'FunctionDeclaration' || !v.refs.length) return null;
    const nodes = v.refs.map((id) => scope.parents.get(id));
    if (!nodes.every((x, n) => x.type === 'CallExpression' && x.callee === v.refs[n] && !x.optional)) return null;
    if (nodes.some((x) => x.arguments.some((a) => a.type === 'SpreadElement'))) return null;
    if ([...walk(v.at)].some((x) => x.type === 'Identifier' && x.name === 'arguments')) return null;
    return nodes.map((node) => ({ node, arguments: node.arguments }));
  }

  // ---- Parameters

  openParameters(v) {
    const { change, round } = this;
    const fn = v.at;
    const calls = this.callsOf(v);
    const isTouched = (x) => [...walk(x)].some((y) => change.has(y));
    if (change.has(fn) || fn.params.some(isTouched) || calls.some(({ node }) => isTouched(node))) return;
    const ways = fn.params.map((p, n) => this.#wayFor(p, n, calls));
    if (!ways.some(Boolean)) return;
    // Behind a parameter that is missing in a call everything is missing.
    const last = ways.findLastIndex(Boolean);
    if (calls.some((c) => c.arguments.length < last)) return;
    for (const { node, arguments: given } of calls)
      change.set(node, () => {
        const list = given.flatMap((x, n) => ways[n]?.given(x) ?? [change.part(x)]);
        if (given.length === last) list.push(...ways[last].given(undefined));
        return `${change.of(node.callee)}(${list.join(', ')})`;
      });
    const begins = ways.flatMap((way) => way?.begins ?? []);
    change.set(fn, () => {
      const params = fn.params.flatMap((p, n) => ways[n]?.params ?? [change.of(p)]);
      const kind = `${fn.async ? 'async ' : ''}function${fn.generator ? '*' : ''}`;
      const body = fn.body.body.map((s) => change.of(s)).join('\n');
      return `${kind} ${fn.id.name}(${params.join(', ')}) {\n${begins.join('\n')}\n${body}}`;
    });
    round.isLinked = true;
    round.count('objects', ways.filter(Boolean).length);
  }
  // How the parameter `p` is given in another way: { params, given(argument), begins }, or null.
  #wayFor(p, n, calls) {
    const id = p.type === 'AssignmentPattern' ? p.left : p;
    const own = id.type === 'Identifier' ? this.scope.of.get(id) : null;
    if (!own || own.writes.length || own.declared.length !== 1) return null;
    const values = calls.map((c) => c.arguments[n] ?? (p.type === 'AssignmentPattern' ? p.right : null));
    if (values.some((x) => !x)) return null;
    if (p.type === 'AssignmentPattern' && !isFresh(p.right)) return null;
    if (values.every((x) => x.type === 'ObjectExpression')) return this.#wayOfObject(own, p, values);
    if (p === id && values.every((x) => x.type === 'ArrayExpression')) return this.#wayOfList(own, values);
    return null;
  }
  #wayOfObject(own, p, values) {
    const { change } = this;
    // An empty object that is made for each call belongs to the function.
    if (values.every((x) => !x.properties.length))
      return { params: [], given: () => [], begins: [`var ${own.name} = {};`] };
    const parts = values.map(partsOf);
    if (parts.some((x) => !x)) return null;
    const keys = [...new Set(parts.flatMap((x) => [...x.keys()]))];
    // Each call works its parts out in this order. What it does not give comes behind them.
    if (!parts.every((x) => [...x.keys()].every((key, n) => key === keys[n]))) return null;
    const uses = own.refs.map((id) => this.#useOf(id));
    if (!uses.every((use) => use && keys.includes(use.key) && !use.isCallee && !change.has(use.node))) return null;
    const names = new Map(keys.map((key) => [key, this.#newName(`${own.name}_${key}`)]));
    for (const { node, key } of uses) change.set(node, () => names.get(key));
    const given = (x) => {
      const mine = partsOf(x ?? p.right);
      return keys.map((key) => (mine.has(key) ? change.part(mine.get(key)) : 'void 0'));
    };
    return { params: [...names.values()], given, begins: [] };
  }
  // `[a, b.c = 1] = list`, which is all that is done with the list.
  #wayOfList(own, values) {
    const { change, scope } = this;
    if (own.refs.length !== 1 || values.some((x) => x.elements.some((y) => !y || y.type === 'SpreadElement')))
      return null;
    const [id] = own.refs;
    const taken = scope.parents.get(id);
    const statement = scope.parents.get(taken);
    if (taken.type !== 'AssignmentExpression' || taken.operator !== '=' || taken.right !== id) return null;
    if (taken.left.type !== 'ArrayPattern' || statement.type !== 'ExpressionStatement' || change.has(statement))
      return null;
    const targets = taken.left.elements.map((x) => (x?.type === 'AssignmentPattern' ? [x.left, x.right] : [x]));
    if (!targets.every(([x]) => !x || x.type === 'Identifier' || isPath(x))) return null;
    const count = Math.max(targets.length, ...values.map((x) => x.elements.length));
    const names = Array.from({ length: count }, (_, n) => this.#newName(`${own.name}_${n}`));
    change.put(statement, () =>
      targets
        .map(([x, other], n) => {
          if (!x) return '';
          const value = other ? `${names[n]} === void 0 ? ${change.part(other)} : ${names[n]}` : names[n];
          return `${change.of(x)} = ${value};`;
        })
        .join('\n'),
    );
    const given = (x) => names.map((_, n) => (x.elements[n] ? change.part(x.elements[n]) : 'void 0'));
    return { params: names, given, begins: [] };
  }
  #newName(wish) {
    const base = wish.replace(/[^\w$]/g, '_');
    const { names } = this.round;
    let name = base;
    for (let n = 2; names.has(name) || this.scope.assigned.has(name) || this.round.outside.has(name); n++)
      name = `${base}_${n}`;
    names.add(name);
    return name;
  }
  // The part of an object that is read or written there: { node, key, isCallee }, or null for any other use.
  #useOf(id) {
    const node = this.scope.parents.get(id);
    if (node.type !== 'MemberExpression' || node.object !== id || node.optional || node.computed) return null;
    const above = this.scope.parents.get(node);
    if (above.type === 'UnaryExpression' && above.operator === 'delete') return null;
    const { name } = node.property;
    if (node.property.type !== 'Identifier' || !PLAIN_KEY(name)) return null;
    return { node, key: name, isCallee: above.callee === node || above.tag === node };
  }

  // ---- Functions that are properties

  // `o.f = function (...all) { return g(1, o, all); }` and later `o.f(x)`: there it says `g(1, o, [x])`.
  putRelaysOf(v) {
    const { scope } = this;
    for (const x of walk(v.at)) {
      if (x.type !== 'AssignmentExpression' || x.operator !== '=' || this.#homeOf(x) !== v.at) continue;
      const relay = this.#relayOf(x.right);
      if (!relay || x.left.type !== 'MemberExpression' || x.left.object.type !== 'Identifier') continue;
      const statement = scope.parents.get(x);
      if (statement.type !== 'ExpressionStatement') continue;
      const { object } = x.left;
      const owner = scope.of.get(object);
      const key = this.#useOf(object)?.key;
      if (!key || !owner || owner.scope.node !== v.at || !this.#isOwn(owner)) continue;
      // Another write, or a use in another function, is no call that #putRelay takes.
      const uses = this.#allUses(owner)?.filter((use) => use.key === key && use.node !== x.left);
      if (uses) this.#putRelay(statement, relay, uses);
    }
  }
  // An object that the function makes anew each time it is called.
  #isOwn(owner) {
    const { parents } = this.scope;
    if (owner.writes.length || owner.declared.length !== 1 || owner.init?.type !== 'ObjectExpression') return false;
    const list = parents.get(parents.get(owner.declared[0]));
    return !owner.init.properties.length && isListed(list, parents.get(list));
  }
  // Every use of an object, also in the functions of the script that it is given to, or null when others could get it.
  #allUses(owner) {
    const uses = [];
    const seen = new Set([owner]);
    for (const v of seen) {
      if (v.writes.length || v.declared.length !== 1) return null;
      for (const id of v.refs) {
        const use = this.#useOf(id);
        if (use) {
          uses.push(use);
          continue;
        }
        const call = this.scope.parents.get(id);
        const n = call.type === 'CallExpression' ? call.arguments.indexOf(id) : -1;
        const fn = n < 0 || call.callee.type !== 'Identifier' ? null : this.scope.of.get(call.callee);
        const p = fn && this.callsOf(fn) ? fn.at.params[n] : null;
        if (p?.type !== 'Identifier') return null;
        seen.add(this.scope.of.get(p));
      }
    }
    return uses;
  }
  // A function that only calls another one with constants, variables that never change, and all that it got.
  #relayOf(fn) {
    if (!/^(FunctionExpression|ArrowFunctionExpression)$/.test(fn.type) || fn.async || fn.generator || fn.id)
      return null;
    if (fn.params.length !== 1 || fn.params[0].type !== 'RestElement') return null;
    const rest = this.scope.of.get(fn.params[0].argument);
    const [s, ...more] =
      fn.body.type === 'BlockStatement' ? fn.body.body : [{ type: 'ReturnStatement', argument: fn.body }];
    const call = !more.length && s?.type === 'ReturnStatement' ? s.argument : null;
    if (!rest || call?.type !== 'CallExpression' || call.callee.type !== 'Identifier') return null;
    if (!this.callsOf(this.scope.of.get(call.callee) ?? {})) return null;
    const places = call.arguments.filter((x) => x.type === 'Identifier' && this.scope.of.get(x) === rest);
    if (places.length !== 1 || rest.refs.length !== 1) return null;
    return call.arguments.every((x) => x === places[0] || this.#isSteady(x)) ? { call, place: places[0] } : null;
  }
  // Whether it gives the same a little earlier or later, and changes nothing.
  #isSteady(x) {
    if (x.type === 'Identifier') {
      const v = this.scope.of.get(x);
      return !!v && !v.writes.length;
    }
    if (x.type === 'ObjectExpression') return !!partsOf(x) && [...partsOf(x).values()].every((y) => this.#isSteady(y));
    try {
      this.run.value(x, new Map());
      return true;
    } catch (e) {
      if (e instanceof Unknown) return false;
      throw e;
    }
  }
  #putRelay(statement, { call, place }, uses) {
    const { change, scope, round } = this;
    const list = listOf(scope.parents.get(statement));
    // Only calls behind it in the same list of statements: there it is certain that the property has this function.
    const isBehind = (node) => {
      let x = node;
      while (x && !list?.includes(x)) {
        if (isFunction(x)) return false;
        x = scope.parents.get(x);
      }
      return !!x && list.indexOf(x) > list.indexOf(statement);
    };
    const places = uses.map(({ node }) => {
      const above = scope.parents.get(node);
      const isLast = above.type === 'SequenceExpression' && above.expressions.at(-1) === node;
      const isPlain = isLast && above.expressions.slice(0, -1).every((x) => x.type === 'Literal');
      const callee = isPlain ? above : node;
      const at = scope.parents.get(callee);
      const isCall = at.type === 'CallExpression' && at.callee === callee && !at.optional;
      return isCall && isBehind(at) && !at.arguments.some((x) => x.type === 'SpreadElement') ? at : null;
    });
    if (!places.length || places.some((x) => !x || change.has(x)) || change.has(statement)) return;
    for (const at of places) {
      const textOf = (x) => (x === place ? `[${at.arguments.map((y) => change.part(y)).join(', ')}]` : change.part(x));
      round.replace(at, 'relays', () => `${call.callee.name}(${call.arguments.map(textOf).join(', ')})`);
    }
    change.put(statement, () => '');
    round.isLinked = true;
  }
}

const isPath = (x) => x.type === 'Identifier' || (x.type === 'MemberExpression' && !x.computed && isPath(x.object));
// `{ a: 1, b: x }` as Map name -> value, or null if anything about it is special.
function partsOf({ properties }) {
  const parts = new Map();
  for (const p of properties) {
    if (p.type !== 'Property' || p.kind !== 'init' || p.method || p.shorthand || p.computed) return null;
    if (p.key.type !== 'Identifier' || !PLAIN_KEY(p.key.name) || parts.has(p.key.name)) return null;
    parts.set(p.key.name, p.value);
  }
  return parts;
}
// `{}` or `{ a: {} }`: where it is made makes no difference.
const isFresh = (x) =>
  x.type === 'Literal' || (x.type === 'ObjectExpression' && x.properties.every((p) => partsOf(x) && isFresh(p.value)));
