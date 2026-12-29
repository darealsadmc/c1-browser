// Whether a variable certainly has its value where it is read. `var o = { a: 1 }` can stand in a branch that did not
// run,
// or behind a call that already reads `o.a`; then the original stops with an error or takes another way.
import { listOf } from './rewrite.js';
import { below, isFunction } from './scopes.js';

export class Existing {
  #reached = new Map(); // List of statements -> { at, seen }: what can run before the statement `at` of it
  constructor(scope) {
    this.scope = scope;
  }
  /** `giver`: the declarator or the assignment that gives the value, `id`: the place that reads the variable. */
  at(giver, id) {
    const { parents } = this.scope;
    const home = this.#homeOf(giver);
    let statement = parents.get(giver);
    if (statement.type === 'AssignmentExpression') return false;
    if (statement.type === 'SequenceExpression') statement = parents.get(statement);
    const list = listOf(parents.get(statement));
    if (!list || !/^(ExpressionStatement|VariableDeclaration)$/.test(statement.type)) return false;
    const last = list.at(-1);
    const isBehind = id.start >= giver.end && id.end <= last.end;
    // A function that is declared can be called from above, wherever it stands.
    if (isBehind && !this.#isHoisted(id, home)) return true;
    const isAlways = parents.get(statement) === home || parents.get(statement) === home.body;
    return isAlways && this.#homeOf(id) !== home && this.#isIn(id, home) && !this.#isReached(list, statement, id);
  }
  #isIn(id, node) {
    return id.start >= node.start && id.end <= node.end;
  }
  #homeOf(node) {
    let x = this.scope.parents.get(node);
    while (x && !isFunction(x) && x.type !== 'Program') x = this.scope.parents.get(x);
    return x;
  }
  #isHoisted(id, home) {
    for (let x = this.#homeOf(id); x && x !== home; x = this.#homeOf(x)) {
      if (x.type === 'FunctionDeclaration') return true;
    }
    return false;
  }
  // Whether something before the statement can lead to this place: it stands there, or in a function that is used
  // there,
  // or in one that such a function uses.
  #isReached(list, statement, id) {
    const at = list.indexOf(statement);
    let known = this.#reached.get(list);
    if (!known || known.at > at) this.#reached.set(list, (known = { at: 0, seen: new Set() }));
    for (; known.at < at; known.at++) if (!this.#isDeclaration(list[known.at])) this.#reach(list[known.at], known.seen);
    // The statement itself can also call something before it gives the value.
    const seen = new Set(known.seen);
    this.#reach(statement, seen);
    return seen.has(id);
  }
  #isDeclaration(node) {
    return node.type === 'FunctionDeclaration';
  }
  #reach(start, seen) {
    const queue = [start];
    while (queue.length) {
      const node = queue.pop();
      if (seen.has(node)) continue;
      seen.add(node);
      queue.push(...below(node));
      const v = node.type === 'Identifier' ? this.scope.of.get(node) : null;
      if (!v) continue;
      if (v.init) queue.push(v.init);
      for (const w of [...v.writes, ...v.declared]) {
        const above = this.scope.parents.get(w);
        if (isFunction(above) || /^(AssignmentExpression|Class)/.test(above.type)) queue.push(above);
      }
    }
  }
}
