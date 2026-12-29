// The state of a loop that chooses between blocks: which variables it is, and what they are when the loop begins. See
// src/unflatten.js.
import { calculatedFrom, COMPARES, decisionOf } from './flat-choice.js';
import { listOf } from './rewrite.js';
import { below, isFunction, walk } from './scopes.js';
import { SmallRun, Unknown } from './small-run.js';

export class Unclear extends Error {}
export const unclear = (why) => {
  throw new Unclear(why);
};
export const statement = (expression) => ({ type: 'ExpressionStatement', expression });
export const EVERY_LOOP = /^(For(In|Of)?|While|DoWhile)Statement$/;
const bodyOf = (node) =>
  (node.type === 'BlockStatement' ? node.body : [node]).filter((s) => s.type !== 'EmptyStatement');

export class FlatStart {
  /** `node`: the loop, `whole`: the same with its labels. */
  constructor(round, { node, whole }) {
    Object.assign(this, { round, node, whole });
    const { scope, constants } = round;
    this.scope = scope;
    this.run = new SmallRun(scope, constants, (variable, id) => round.keeps(variable, id));
    this.home = this.functionOf(node);
    this.list = bodyOf(node.body);
    this.inlined = this.#partsCalled();
  }
  functionOf(node) {
    const { parents } = this.scope;
    let x = parents.get(node);
    while (x && !isFunction(x) && !/^(Program|StaticBlock)$/.test(x.type)) x = parents.get(x);
    return x;
  }
  isInside(id, node = this.whole) {
    return id.start >= node.start && id.end <= node.end;
  }
  can(work) {
    try {
      work();
      return true;
    } catch (e) {
      if (e instanceof Unknown || e instanceof Unclear) return false;
      throw e;
    }
  }

  textOf(v) {
    if (Array.isArray(v)) return `[${v.map((x) => this.textOf(x))}]`;
    return typeof v === 'string' ? JSON.stringify(v) : Object.is(v, -0) ? '-0' : String(v);
  }
  // ---- Functions of a list that are the blocks

  // The functions of `const parts = [() => …, …]` when the loop only calls them: `parts[s]()`.
  #partsCalled() {
    const { of, parents } = this.scope;
    const found = new Set();
    for (const s of this.list) {
      const x = s.type === 'ExpressionStatement' ? s.expression : null;
      const call = x?.type === 'AssignmentExpression' ? x.right : x;
      const list =
        call?.type === 'CallExpression' && call.callee.type === 'MemberExpression' ? call.callee.object : null;
      const v = list?.type === 'Identifier' ? of.get(list) : null;
      if (!v || v.writes.length || v.refs.length !== 1 || v.declared.length !== 1) continue;
      const parts = v.init?.type === 'ArrayExpression' ? v.init.elements : [];
      const isPlain = parts.length && parts.every((f) => f && isFunction(f) && this.#canStandInLoop(f));
      if (isPlain && !call.arguments.length && !call.optional && parents.get(v.init))
        for (const f of parts) found.add(f);
    }
    return found;
  }
  #canStandInLoop(f) {
    if (f.async || f.generator || f.params.length || f.id) return false;
    const own = (node) => below(node).every((x) => !/^(ThisExpression|MetaProperty|Super)$/.test(x.type) && !(x.type === 'Identifier' && x.name === 'arguments') && own(x)); // prettier-ignore
    if (!own(f.body)) return false;
    // A variable begins without a value each time, which has to be written there.
    return this.scope.variables.every((v) => {
      if (this.functionOf(v.declared[0] ?? f) !== f) return true;
      if (!/^(var|let|const)$/.test(v.kind)) return false;
      const first = [...v.refs, ...v.writes].every(
        (id) => id.start >= v.declared[0].start && this.functionOf(id) === f,
      );
      return first && !!v.init;
    });
  }
  partFor(call, held) {
    if (call?.type !== 'CallExpression' || !this.inlined.size) return null;
    const { object, property, computed } = call.callee;
    const v = object?.type === 'Identifier' ? this.scope.of.get(object) : null;
    const parts = v?.init?.type === 'ArrayExpression' ? v.init.elements : [];
    if (!computed || !this.inlined.has(parts[0])) return null;
    const n = this.run.value(property, held);
    return Number.isInteger(n) && parts[n] ? parts[n] : unclear('a part that is not there');
  }

  // ---- The state

  // The variables that the decisions depend on.
  state() {
    const { of } = this.scope;
    const found = new Set();
    const inner = new Set(); // Declared in the loop, such as `const now = s`
    const look = (node) => {
      for (const x of walk(node)) {
        const v = x.type === 'Identifier' ? of.get(x) : null;
        if (!v || found.has(v) || inner.has(v) || this.#isSteady(v, x)) continue;
        if (v.declared.some((id) => this.isInside(id, this.node.body))) {
          inner.add(v);
          if (v.init) look(v.init);
        } else found.add(v);
      }
    };
    const first = this.list.find((s) => !(s.type === 'VariableDeclaration' && s.declarations.every((d) => d.init)));
    const decides = decisionOf(first);
    if (first?.type === 'SwitchStatement') {
      look(first.discriminant);
      for (const c of first.cases) if (c.test) look(c.test);
    } else if (decides) look(decides);
    else if (this.inlined.size && first?.type === 'ExpressionStatement') {
      const x = first.expression;
      look((x.type === 'AssignmentExpression' ? x.right : x).callee.property);
    } else unclear('the loop does something else first');
    if (this.node.test) look(this.node.test);
    for (const v of [...found, ...inner]) {
      const reason = this.#unfit(v);
      if (reason) unclear(reason);
    }
    // A `var` lives on after the loop.
    const isAfter = (id) => !this.isInside(id, this.node.body);
    if ([...inner].some((v) => v.refs.some(isAfter))) unclear('a variable of the loop is read outside of it');
    // What the state is calculated from and compared with, as far as it can be followed as well.
    const extend = (node) => {
      for (const x of calculatedFrom(node)) {
        const v = x.type === 'Identifier' ? of.get(x) : null;
        if (v && !found.has(v) && !inner.has(v) && !this.#isSteady(v, x) && this.#canFollow(v, found)) found.add(v);
      }
    };
    for (const v of found) {
      for (const id of [...v.writes, ...v.declared]) {
        const above = this.scope.parents.get(id);
        const value = above.type === 'AssignmentExpression' ? above.right : above.id === id ? above.init : null;
        if (value) extend(value);
      }
      for (const id of v.refs) {
        const above = this.scope.parents.get(id);
        if (above.type === 'BinaryExpression' && COMPARES.has(above.operator))
          [above.left, above.right].forEach(extend);
      }
    }
    return { found, inner };
  }
  #canFollow(v, found) {
    if (this.#unfit(v) || v.declared.some((d) => this.isInside(d))) return false;
    if (this.isFixed(v)) {
      // It must not be less known than what is followed already.
      const known = [...found].filter((w) => w.kind === 'param').map((w) => this.#given().get(w));
      const own = this.#given().get(v);
      return !known.length || own.every((x, n) => x || known.some((list) => list && !list[n]));
    }
    return this.can(() => this.beginning(new Set([v])));
  }
  isInCode(id) {
    return this.isInside(id) || this.inlined.has(this.functionOf(id));
  }
  #unfit(v) {
    if (this.isFixed(v)) return this.#given().has(v) ? null : 'a parameter that is not known';
    if (!/^(var|let|const|param)$/.test(v.kind)) return 'a state of another kind';
    if (v.kind === 'param' && this.#usesArguments()) return 'a parameter that arguments can change';
    if (this.home !== v.scope.body.node) return 'a state from outside of the function';
    const isFar = [...v.refs, ...v.writes].some((id) => {
      const f = this.functionOf(id);
      return f !== this.home && !this.inlined.has(f);
    });
    return isFar ? 'a function inside uses the state' : null;
  }
  // A parameter that nothing changes has one value for each call.
  isFixed(v) {
    return v.kind === 'param' && !v.writes.length && v.declared.length === 1 && !this.isWrittenInto(v);
  }
  // Whether something writes an entry, as in `s[3] += 1`.
  isWrittenInto(v) {
    if (!this.#written.has(v)) this.#written.set(v, v.refs.some((id) => this.#isOwnerOfTarget(id))); // prettier-ignore
    return this.#written.get(v);
  }
  #written = new Map();
  #isOwnerOfTarget(id) {
    const { parents } = this.scope;
    const above = parents.get(id);
    if (above.type !== 'MemberExpression' || above.object !== id) return false;
    const user = parents.get(above);
    return (user.type === 'AssignmentExpression' && user.left === above) || user.type === 'UpdateExpression';
  }
  /** Whether a call of a function of the script does nothing with the list `given[n]` but read its entries. */
  onlyReads({ callee, arguments: given }, n) {
    const { of, parents } = this.scope;
    const v = callee.type === 'Identifier' ? of.get(callee) : null;
    const fn = v && !v.writes.length && v.declared.length === 1 && isFunction(v.init) ? v.init : null;
    if (!fn || given.slice(0, n + 1).some((x) => x.type === 'SpreadElement')) return false;
    if ([...walk(fn)].some((x) => x.type === 'Identifier' && x.name === 'arguments')) return false;
    if (fn.params.slice(0, n).some((x) => x.type === 'RestElement')) return false;
    const p = fn.params[n];
    if (p === undefined) return true;
    if (p.type !== 'Identifier') return false;
    const own = of.get(p);
    return !own.writes.length && own.declared.length === 1 && own.refs.every((id) => {
      const above = parents.get(id);
      const isOwner = above.type === 'MemberExpression' && above.object === id;
      const user = isOwner ? parents.get(above) : null;
      const isRead = isOwner && !this.#isOwnerOfTarget(id) && !/Pattern|^For(In|Of)/.test(user.type);
      return isRead && !(user.type === 'CallExpression' && user.callee === above) && user.operator !== 'delete';
    }); // prettier-ignore
  }
  // A parameter that has its value from the call until the loop changes it.
  changesOnlyInside(v) {
    const { init } = this.node;
    if (v.kind !== 'param' || this.isWrittenInto(v)) return false;
    return v.writes.every((id) => this.isInside(id) && !(init && this.isInside(id, init)));
  }
  #calls;
  #own; // The variable that names this function
  // What the calls of this function give to its parameters: Map variable -> a list with one entry for each call, null
  // where it is not known. `isPartial` says that there can be other calls than those.
  #given() {
    if (this.#calls) return this.#calls;
    this.#calls = new Map();
    const { parents, of, variables } = this.scope;
    const { home } = this;
    if (!isFunction(home) || home.params.some((p) => p.type === 'RestElement')) return this.#calls;
    const above = parents.get(home);
    const isCalledHere = /^(Call|New)Expression$/.test(above.type) && above.callee === home;
    const own = variables.find((v) => (v.kind === 'function' ? v.init === home && !v.writes.length : this.round.valueOf(v) === home)); // prettier-ignore
    const places = (own?.refs ?? []).filter((id) => !own.writes.includes(id)).map((id) => this.#argumentsAt(id));
    const calls = isCalledHere ? [above.arguments] : places.filter(Boolean);
    this.#own = own;
    const isNamed = home.type === 'FunctionExpression' && !!home.id;
    this.isShared = !!own && this.round.isShared(own);
    this.isPartial = isNamed || this.isShared || (!isCalledHere && calls.length < places.length);
    if (!calls.length || this.#usesArguments()) return this.#calls;
    if (own && this.scope.isOpen) this.calledAs = own.name;
    home.params.forEach((p, n) => {
      const v = p.type === 'Identifier' ? of.get(p) : null;
      const values = v ? calls.map((list) => this.#valueGiven(v, list[n])) : [];
      if (values.some((x) => x && !x.same)) this.#calls.set(v, values);
    });
    return this.#calls;
  }
  #usesArguments() {
    return [...walk(this.home.body)].some((x) => x.type === 'Identifier' && x.name === 'arguments');
  }
  #valueGiven(v, x) {
    // A call from inside that passes its own value on brings no other one.
    if (x?.type === 'Identifier' && this.scope.of.get(x) === v && this.isFixed(v)) return { same: true };
    try {
      const value = x ? this.run.value(x, new Map()) : undefined;
      // A list that is written right there belongs to nobody else.
      const isOwn = value === null || typeof value !== 'object' || x.type === 'ArrayExpression';
      return isOwn ? { v: value } : null;
    } catch (e) {
      if (e instanceof Unknown) return null;
      throw e;
    }
  }
  // The arguments when a function is called at this place, as `f(1, 2)` or `f.call(this, 1, 2)`, or null.
  #argumentsAt(id) {
    const { parents } = this.scope;
    let node = parents.get(id);
    const isCall = node.type === 'MemberExpression' && node.object === id && !node.computed && node.property.name === 'call'; // prettier-ignore
    const callee = isCall ? node : id;
    if (isCall) node = parents.get(node);
    if (!/^(Call|New)Expression$/.test(node.type) || node.callee !== callee) return null;
    if (node.arguments.some((x) => x.type === 'SpreadElement')) return null;
    return isCall ? node.arguments.slice(1) : node.arguments;
  }
  // The different ways in which the parameters of the state are given: a list of Map variable -> value.
  ways(state) {
    // A parameter can also be nothing but a place for the state, which the function sets itself.
    this.usesCalls = !this.can(() => this.beginning(state));
    if (!this.usesCalls) {
      this.isPartial = false;
      return [new Map()];
    }
    const given = [...state].filter((v) => this.#given().has(v)).map((v) => [v, this.#given().get(v)]);
    this.isPartial = !!given.length && this.isPartial;
    // Then the loop stays behind what is opened. In ordinary code that would only make it longer.
    if (given.length && this.isShared && !this.#choosesBlocks())
      unclear('another script could call it with other values');
    const ways = new Map();
    for (let n = 0; n < (given[0]?.[1].length ?? 1); n++) {
      if (given.length && given.every(([, values]) => values[n]?.same)) continue;
      if (given.some(([, values]) => !values[n] || values[n].same)) {
        this.isPartial = true;
        continue;
      }
      const way = new Map(given.map(([v, values]) => [v, values[n].v]));
      ways.set(this.textOf([...way.values()]), way);
    }
    return [...ways.values()];
  }
  // Whether the loop does nothing but ask which block is next, as flattened code does.
  #choosesBlocks() {
    const { body } = this.node;
    const [first, second] = (body.type === 'BlockStatement' ? body.body : [body]).filter((s) => !/^(Empty|VariableD)/.test(s.type)); // prettier-ignore
    return first?.type === 'SwitchStatement' || (first?.type === 'IfStatement' && !!first.alternate && !second);
  }
  /**
   * For a state that is a list and is not the same in all calls: the calls of each beginning, as
   * { variable, places: [[identifier of a call]] in the order of `ways` }. Null if one place does more than call it.
   */
  callsByWay(state, ways) {
    const own = this.#own;
    const { parents, scope } = { parents: this.scope.parents, scope: this.scope };
    if (this.isPartial || !own || own.kind !== 'function' || own.declared.length !== 1) return null;
    if (scope.isOpen || own.scope === scope.program || this.home.type !== 'FunctionDeclaration') return null;
    const given = [...state].filter((v) => this.#given().has(v)).map((v) => this.#given().get(v));
    const keys = ways.map((way) => this.textOf([...way.values()]));
    const places = ways.map(() => []);
    for (const [n, id] of own.refs.entries()) {
      const way = given.map((values) => values[n]);
      const isPlain = parents.get(id).type === 'CallExpression' && parents.get(id).callee === id;
      const at = isPlain && way.every((x) => x && !x.same) ? keys.indexOf(this.textOf(way.map((x) => x.v))) : -1;
      if (at < 0) return null;
      places[at].push(id);
    }
    return { variable: own, places };
  }
  // A constant, or a helper function.
  #isSteady(v, id) {
    return isFunction(v.init) || (!v.writes.length && !!v.init && this.can(() => this.run.value(id, new Map())));
  }

  // What the state is when the loop begins: from the statements before it, also those around it.
  beginning(state, given = new Map()) {
    const { parents } = this.scope;
    const earlier = [];
    for (let x = this.whole; x !== this.home; x = parents.get(x)) {
      const above = parents.get(x);
      if (!above) break;
      const list = listOf(above);
      if (list?.includes(x)) earlier.unshift(...list.slice(0, list.indexOf(x)));
      const isRunOnce = !EVERY_LOOP.test(above.type) && !/^Switch/.test(above.type);
      if (!isRunOnce && ![...state].every((v) => earlier.some((s) => v.declared.some((id) => this.isInside(id, s))))) unclear('the loop stands in another loop'); // prettier-ignore
      if (!isRunOnce) break;
    }
    const { init } = this.node;
    const held = new Map([...given].map(([v, x]) => [v, Array.isArray(x) ? [...x] : x]));
    const before = [];
    const isOf = (s) => (id) => this.isInside(id, s);
    let isRead = false;
    for (const s of earlier) {
      if ([...state].some((v) => [...v.writes, ...v.declared].some(isOf(s)))) {
        before.push([s, this.#begin(s, state, held)]);
      } else if ([...state].some((v) => !this.isFixed(v) && v.refs.some(isOf(s)))) isRead = true;
    }
    const others = init ? this.#begin(init.type === 'VariableDeclaration' ? init : statement(init), state, held) : [];
    for (const v of state) {
      if (this.isFixed(v) && held.has(v)) continue;
      const isElsewhere = (id) => !this.isInCode(id) && !earlier.some((s) => this.isInside(id, s));
      if ([...v.refs, ...v.writes].some(isElsewhere)) unclear('the state is used elsewhere');
      if (!held.has(v)) unclear('a state that is not known at the beginning');
    }
    return { held, others, before: isRead ? [] : before };
  }
  // Carries out one statement before the loop. Gives the variables it declares that are not of the state.
  #begin(s, state, held) {
    if (s.type === 'VariableDeclaration') {
      const others = [];
      for (const d of s.declarations) {
        const v = d.id.type === 'Identifier' ? this.scope.of.get(d.id) : null;
        if (!state.has(v)) {
          const uses = (x) => [...x.writes, ...(this.isFixed(x) ? [] : x.refs)].some((id) => this.isInside(id, d));
          if ([...state].some(uses)) unclear('the state is set in another way');
          others.push(d);
        } else if (d.init) held.set(v, this.run.value(d.init, held));
        else if (s.kind !== 'var' || !held.has(v)) held.set(v, undefined);
      }
      return others;
    }
    if (s.type !== 'ExpressionStatement') unclear('the state is set in another way');
    const parts = s.expression.type === 'SequenceExpression' ? s.expression.expressions : [s.expression];
    return parts.filter((x) => {
      const isOf = (id) => this.isInside(id, x);
      if ([...state].some((v) => v.writes.some(isOf))) {
        const v = x.type === 'AssignmentExpression' && x.operator === '=' ? this.scope.of.get(x.left) : null;
        // Whatever it was before.
        if (state.has(v)) held.set(v, this.run.value(x.right, held));
        else this.run.value(x, held);
        return false;
      }
      if ([...state].some((v) => !this.isFixed(v) && v.refs.some(isOf))) unclear('the state is used before the loop');
      return true;
    });
  }
}
