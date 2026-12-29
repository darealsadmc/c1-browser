// Puts code back into loops and branches that was cut into blocks, while a state says which block is next:
// `while (s !== 9) switch (s) { case 4: a(); s += 3; break; ... }`. The blocks can also stand behind comparisons, or
// be functions of a list, and a state can be several numbers or texts, in variables or in a list.
//
// The state has to be known when the loop begins (src/flat-start.js). From there the loop is followed with the state
// in hand: what only changes the state is carried out, what does something else is kept, and where a condition is not
// known both ways are followed. So every state gives one block, however the next state is calculated, and loops and
// branches are made of the blocks (src/flat-text.js). If anything stays unclear, the loop is left as it is. Nothing
// here is a guess from a run.
import { written } from './constants.js';
import { choiceOf, decisionOf, replaced } from './flat-choice.js';
import { EVERY_LOOP, FlatStart, statement, Unclear, unclear } from './flat-start.js';
import { EXIT, textOfBlocks } from './flat-text.js';
import { bare } from './origins.js';
import { withParts } from './rewrite.js';
import { below, isFunction, walk } from './scopes.js';
import { Unknown } from './small-run.js';
import { isAlwaysThere } from './standard.js';

const MOST = 3000; // Blocks of one loop
const LOOP = /^(For|While|DoWhile)Statement$/;
const READS_LIST = /^(slice|at|indexOf|includes|join|concat)$/;
const OTHERS = 'other_beginnings'; // The label of a loop that stays for them
const NOTHING = { type: 'EmptyStatement' };

/** `why`, for tests: gets the reason for each loop that is left as it is. */
export function unflatten(round, why = () => {}) {
  // A loop is written anew from the text of this round. Of a change at several places that belong together, such as a
  // parameter and all calls, a part would be lost.
  if (round.isLinked) return;
  const { change, scope } = round;
  for (const node of round.each(round.nodes)) {
    if (!LOOP.test(node.type)) continue;
    const labels = [];
    let whole = node;
    while (scope.parents.get(whole)?.type === 'LabeledStatement') {
      whole = scope.parents.get(whole);
      labels.push(whole.label.name);
    }
    if (change.has(whole) || labels.some((name) => name.startsWith(OTHERS))) continue;
    try {
      const machine = new Machine(round, { node, whole, labels });
      const several = machine.several();
      if (several) {
        if (!several.places) unclear('a list that begins with several values, and not only calls');
        giveCopies(round, machine, several, why);
        continue;
      }
      const { text, before } = machine.solve();
      if (!change.put(whole, () => text)) continue;
      for (const [s, others] of before) {
        change.put(s, () => remaining(s, others.map((x) => change.of(x)))); // prettier-ignore
      }
      round.count('unflattened');
      const { left } = machine;
      const { calledAs, usesCalls } = machine.start;
      if (machine.start.isPartial) round.count('partly_unflattened');
      round.state.left = (round.state.left ?? 0) + (machine.start.isPartial ? 0 : left);
      if (calledAs && usesCalls && !machine.start.isPartial) (round.state.calledHere ??= new Set()).add(calledAs);
    } catch (e) {
      if (!(e instanceof Unclear || e instanceof Unknown))
        round.state.failures.add('unflatten', e, node.start, 'this loop stayed as it was');
      why(node, e.message);
    }
  }
}

// One copy of a function for each way in which its calls give the state, each with the loop opened for its beginning. A
// way that cannot be opened gets the function as it was.
const MOST_GROWN = 3; // Times the letters of the function
const FREE = 200_000; // Letters that never count as too many
function giveCopies(round, machine, { variable, places, ways }, why) {
  const { change, scope, state } = round;
  const { home, whole } = machine;
  // The tables of decoders go by name, and a copy has the same names in it.
  const isInside = (id) => id.start >= home.start && id.end <= home.end;
  if (scope.variables.some((v) => state.decoders?.has(v.name) && v.declared.some(isInside))) unclear('a decoder in it');
  if (change.has(home)) return;
  const passed = new Set();
  const isOpened = ways.map((way) => {
    try {
      const one = machine.for(way);
      const { length } = one.solve().text;
      for (const x of one.passed) passed.add(x);
      return length;
    } catch (e) {
      if (!(e instanceof Unclear || e instanceof Unknown)) throw e;
      why(machine.node, e.message);
      return 0;
    }
  });
  const [size, inLoop] = [home, whole].map((x) => x.end - x.start);
  const made = isOpened.reduce((sum, length) => sum + size - inLoop + (length || inLoop), 0);
  if (!isOpened.some(Boolean)) unclear('no beginning can be opened');
  if (made > FREE + MOST_GROWN * size) unclear('too many copies');

  const taken = new Set([...scope.of].map(([id]) => id.name));
  const names = places.map((_, n) => {
    let name = variable.name;
    for (let k = n + 1; n && (taken.has(name) || name === variable.name); k++) name = `${variable.name}_${k}`;
    taken.add(name);
    return name;
  });
  // Once more, because the calls inside of it have other names now.
  places.forEach((ids, n) => ids.forEach((id) => change.set(id, () => names[n])));
  const renamed = new Map(places.flatMap((ids, n) => ids.map((id) => [id, names[n]])));
  const opened = ways.map((way, n) => (isOpened[n] ? machine.for(way, renamed).solve() : null));
  let current = 0;
  change.put(home, () =>
    names
      .map((_, n) => {
        current = n;
        return change.inside(home);
      })
      .join('\n'),
  );
  change.set(home.id, () => names[current]);
  change.put(whole, () => opened[current]?.text ?? change.inside(whole));
  for (const [s, others] of opened.find(Boolean).before) {
    const rest = () => remaining(s, others.map((x) => change.of(x))); // prettier-ignore
    change.put(s, () => (opened[current] ? rest() : change.inside(s)));
  }
  round.count('unflattened');
  round.count('copied', places.length - 1);
  if (isOpened.every(Boolean)) state.left = (state.left ?? 0) + machine.leftWith(passed);
  state.isCopied = true;
}

// A statement before the loop without the state: `parts` are the texts of its other variables or expressions.
function remaining(s, parts) {
  if (!parts.length) return '';
  return s.type === 'VariableDeclaration' ? `${s.kind} ${parts.join(', ')};` : parts.map((x) => `(${x});`).join('\n');
}
const isJump = (s) => /^(Return|Throw|Break|Continue)Statement$/.test(s.type);

class Machine {
  #blocks = new Map(); // Key -> block
  #ids = new Map(); // Node -> number, for the keys
  #todo = [];
  #made = new Map(); // What was made of a node, by what it is, so that it is the same each time
  #touched = new Map();
  #hoisted = new Set();
  #passed = new Set(); // Statements that some state leads to
  #tops = 0;
  #leaves = new Set(); // What the decisions came to
  constructor(round, about) {
    Object.assign(this, { round, ...about });
    this.scope = round.scope;
    this.start = about.start ?? new FlatStart(round, about);
    const { run, home, list } = this.start;
    Object.assign(this, { run, home, list, isLate: this.node.type === 'DoWhileStatement' });
  }
  #once(what, node, make) {
    if (!this.#made.has(what)) this.#made.set(what, new Map());
    const all = this.#made.get(what);
    if (!all.has(node)) all.set(node, make());
    return all.get(node);
  }
  // What else the head of a `for` begins with, as a block before the first round.
  #afterHead(others, held, entry, n) {
    const { init } = this.node;
    if (!others.length) return entry;
    return this.#block(`head ${n}`, (block) => {
      for (const x of others) {
        const isDeclared = x.type === 'VariableDeclarator';
        if (isDeclared && x.id.type !== 'Identifier') unclear('a pattern in the head of the loop');
        block.body.push(isDeclared ? this.#restWritten({ of: init, target: x.id, value: x.init }, held) : `(${this.#written(x, held)});`); // prettier-ignore
      }
      block.end = { go: entry };
    });
  }

  // ---- Following the loop

  // The state is looked for once.
  #look() {
    if (this.ways) return;
    const { found, inner } = this.start.state();
    if (!found.size) unclear('no state');
    this.inner = inner;
    this.found = found;
    this.state = new Set([...found, ...inner]);
    this.ways = this.start.ways(found);
  }
  /**
   * When the state is a list that the function changes and its calls begin with several: { ways, variable, places }.
   * No comparison at the beginning could tell these apart.
   */
  several() {
    this.#look();
    const { ways } = this;
    if (ways.length < 2 || ways.length > 100) return null;
    if (this.#vary(ways).every((v) => this.#keepsItsBeginning(v))) return null;
    return { ways, ...this.start.callsByWay(this.found, ways) };
  }
  // The parameters that could tell which way it is.
  #vary(ways) {
    return [...ways[0].keys()].filter((v) => this.start.isPartial || new Set(ways.map((way) => way.get(v))).size > 1);
  }
  #keepsItsBeginning(v) {
    return this.start.isFixed(v) || this.start.changesOnlyInside(v);
  }
  /** The same machine for one of the ways in which it begins. `renamed`: identifier -> the name it gets. */
  for(way, renamed = new Map()) {
    const { round, node, whole, labels, start, found, inner, ways } = this;
    const one = new Machine(round, { node, whole, labels, start, only: way });
    one.#touched = this.#touched;
    return Object.assign(one, { renamed, found, inner, ways, state: this.state });
  }
  get passed() {
    return this.#passed;
  }
  solve() {
    this.#look();
    const { found } = this;
    const ways = this.only ? [this.only] : this.ways;
    if (!ways.length || ways.length > 100) unclear('no call, or too many');
    if (this.#seesEval()) unclear('eval can see the state');
    const begun = ways.map((way) => this.start.beginning(found, way));
    const [{ before }] = begun;
    const entries = begun.map(({ held, others }, n) => {
      const first = this.#copy(held); // The condition can change the state
      return this.#afterHead(others, first, this.isLate ? this.#top(held) : this.#next(held, true), n);
    });
    const entry = this.#entry(ways, entries);
    while (this.#todo.length) this.#todo.pop()();
    if (!this.#isChoice(ways.length)) unclear('it is no choice between blocks');
    const text = textOfBlocks(this.#blocks, entry, this.#labelsTaken());
    if (text === null) unclear('jumps that no loop can stand for');
    const names = this.#hoisted.size ? `let ${[...this.#hoisted].join(', ')};\n` : '';
    const lost = this.#lost();
    const made = names ? `{\n${names}${text}\n}` : text;
    // A state that others can see keeps its declaration.
    const isKept = this.start.isPartial || this.#shared.length > 0;
    return { text: lost.length ? `var ${lost.join(', ')};\n${made}` : made, before: isKept ? [] : before };
  }
  // The state that other scripts of the page can read.
  get #shared() {
    return [...this.state].filter((v) => this.round.isShared(v));
  }
  // Variables that only something declares which is left out, as every declaration of the state is. They exist all the
  // same.
  #lost() {
    const isLeft = (id) => {
      const { parents } = this.scope;
      for (let x = parents.get(id); x && x !== this.whole; x = parents.get(x))
        if (this.#passed.has(x) && !/^(Block|If|Switch)/.test(x.type) && !this.#touches(x)) return false;
      return true;
    };
    return this.scope.variables
      .filter((v) => v.kind === 'var' && v.scope.node === this.home && !this.#hoisted.has(v.name))
      .filter((v) => (this.state.has(v) ? this.round.isShared(v) : v.refs.length || this.round.isShared(v)))
      .filter((v) => v.declared.every((id) => this.start.isInside(id) && (this.state.has(v) || isLeft(id))))
      .map((v) => v.name);
  }
  // An ordinary loop with a counter would only be written out round by round, and is easier to read as it is. There the
  // number goes on in the same way whatever was chosen, and rounds with different numbers do the same.
  #isChoice(ways) {
    const last = this.list.at(-1);
    const isCounter = !!this.node.update || (this.list.length > 1 && !decisionOf(last) && this.#touches(last));
    const blocks = this.#leaves.size;
    if (isCounter) return blocks > 2 && this.#tops <= ways * (blocks + 1);
    return this.#tops <= ways * (2 * blocks + 3);
  }
  // Each way to call the function begins at a block of its own. With calls that are not known the loop itself stays for
  // every other beginning.
  #entry(ways, entries) {
    if (!this.start.isPartial && new Set(entries).size === 1) return entries[0];
    const vary = this.#vary(ways);
    if (!vary.every((v) => this.#keepsItsBeginning(v))) unclear('a parameter that changes begins with several values');
    const testOf = (way) => ['js', vary.map((v) => this.#testFor(v, way.get(v))).join(' && '), true];
    const others = this.start.isPartial
      ? {
          go: this.#block('others', (block) => {
            const { change } = this.round;
            block.body.push(`${OTHERS}: ${change.inside(this.whole)}`);
            block.end = { go: this.#exit() };
          }),
        }
      : null;
    let end = others ?? { go: entries.at(-1) };
    for (let n = ways.length - (others ? 1 : 2); n >= 0; n--)
      end = { test: testOf(ways[n]), yes: { go: entries[n] }, no: end };
    return this.#block('entry', (block) => (block.end = end));
  }
  #testFor(v, value) {
    if (Number.isNaN(value) || Object.is(value, -0)) unclear('a beginning that no comparison finds');
    return `${v.name} === ${written(value)}`;
  }
  #seesEval() {
    if (!this.scope.isOpen) return false;
    return [...walk(this.home)].some((x) => x.type === 'WithStatement' || (x.type === 'CallExpression' && x.callee.name === 'eval')); // prettier-ignore
  }
  /** How many statements of the loop no state leads to. They are left out. */
  get left() {
    return this.leftWith(this.#passed);
  }
  leftWith(passed) {
    const count = (node) => {
      if (passed.has(node)) return this.#touches(node) || /^(Block|If|Switch)/.test(node.type) ? inside(node) : 0;
      if (/^(Block|If|Switch)Statement$/.test(node.type)) return inside(node);
      return /^(Break|Continue|Empty)Statement$/.test(node.type) ? 0 : 1;
    };
    const inside = (node) => {
      let sum = 0;
      for (const x of below(node))
        if (/Statement$|Declaration$/.test(x.type)) sum += count(x);
        else if (x.type === 'SwitchCase') sum += inside(x);
      return sum;
    };
    return this.list.reduce((sum, s) => sum + count(s), 0);
  }
  #labelsTaken() {
    return new Set(this.round.nodes.filter((x) => x.type === 'LabeledStatement').map((x) => x.label.name));
  }
  #keyOf(held) {
    return [...this.state].map((v) => this.start.textOf(held.get(v))).join(';');
  }
  #numberOf(node) {
    if (!this.#ids.has(node)) this.#ids.set(node, this.#ids.size);
    return this.#ids.get(node);
  }
  #copy(held) {
    return new Map([...held].map(([v, x]) => [v, Array.isArray(x) ? [...x] : x]));
  }
  // The block that begins at `key`, made later by `make`.
  #block(key, make) {
    if (!this.#blocks.has(key)) {
      if (this.#blocks.size >= MOST) unclear('too many states');
      const block = { id: key, body: [], end: null };
      this.#blocks.set(key, block);
      this.#todo.push(() => make(block));
    }
    return key;
  }
  // The body of the loop from its beginning.
  #top(given) {
    const held = this.#copy(given);
    for (const v of this.inner) held.delete(v);
    return this.#block(`top ${this.#keyOf(held)}`, (block) => {
      this.#tops++;
      this.#follow(block, { list: this.list, at: 0, up: null, isDeciding: true }, held);
    });
  }
  // Behind the body: the update and the condition, which may write the state.
  #next(held, isFirst = false) {
    const { test, update } = this.node;
    if (update && !isFirst) this.run.value(update, held);
    return test && !this.run.value(test, held) ? this.#leave(held) : this.#top(held);
  }
  // Out of the loop. Another script can read a state that stands at the top, so there it gets its last value.
  #leave(held) {
    const shared = this.#shared;
    if (!shared.length) return this.#exit();
    return this.#block(`left ${this.#keyOf(held)}`, (block) => {
      for (const v of shared) {
        const value = held.get(v);
        const isPlainValue = value === null || typeof value !== 'object';
        if (!held.has(v) || !isPlainValue || !this.round.canWrite(value))
          unclear('another script could read the state');
        block.body.push(`${v.name} = ${written(value)};`);
      }
      block.end = { go: this.#exit() };
    });
  }
  #exit() {
    return this.#block(EXIT, (block) => (block.end = { stop: EXIT }));
  }
  #placeKey(place) {
    let key = '';
    for (let p = place; p; p = p.up) key += p.at < p.list.length ? `${this.#numberOf(p.list[p.at])} ` : 'e ';
    return key;
  }
  // Goes on at a place: { list, at, up: the place behind the statement that holds this list }. A place of a switch is
  // `isSwitch`, that of a function that stands here has `result`, the variable that gets what it returns, or null.
  #at(place, given) {
    const held = this.#copy(given);
    return this.#block(`${this.#placeKey(place)}| ${this.#keyOf(held)}`, (block) => this.#follow(block, place, held));
  }
  #follow(block, from, held) {
    let place = from;
    for (;;) {
      while (place && place.at >= place.list.length) place = place.up;
      if (!place) {
        block.end = { go: this.#next(held) };
        return;
      }
      const node = place.list[place.at];
      const { isDeciding } = place;
      this.#passed.add(node);
      const next = this.#step(node, { ...place, at: place.at + 1 }, held, block);
      if (isDeciding && !next?.isDeciding) this.#leaves.add(node);
      if (next === null) return; // The block has its end
      place = next ?? { ...place, at: place.at + 1, isDeciding: false };
    }
  }
  // Does one statement. Gives another place to go on, undefined for the next statement, or null when `block` has
  // ended.
  #step(node, place, held, block) {
    const end = (by) => {
      block.end = by;
      return null;
    };
    const up = { ...place, isDeciding: false };
    const into = (list, more) => ({ list, at: 0, up, ...more });
    switch (node.type) {
      case 'EmptyStatement':
        return place;
      case 'BlockStatement':
        if (!this.#touches(node) && !place.isDeciding) break;
        if (node.body.some((s) => /^(Class|Function)Declaration$/.test(s.type))) unclear('a block with functions');
        return into(node.body, { isDeciding: place.isDeciding });
      case 'VariableDeclaration':
        return this.#declare(node, place, held, block);
      case 'ExpressionStatement':
        return this.#expression(node.expression, up, held, block, place.isDeciding ? place : null);
      case 'IfStatement': {
        const known = this.#known(node.test, held);
        if (known) {
          const way = known.v ? node.consequent : node.alternate;
          return way ? into([way], { isDeciding: place.isDeciding }) : place;
        }
        if (!this.#touches(node)) break;
        return end(this.#fork(node.test, into([node.consequent]), into([node.alternate ?? NOTHING]), held));
      }
      case 'SwitchStatement': {
        const known = this.#known(node.discriminant, held);
        const from = known ? this.#caseOf(node, known.v, held) : null;
        if (from && !from.length) return place;
        if (from) return into(from, { isSwitch: true, isDeciding: place.isDeciding });
        if (this.#touches(node)) unclear('a choice that is not known');
        break;
      }
      case 'LabeledStatement':
        if (this.#touches(node)) unclear('a jump to a label in the loop');
        break;
      case 'ReturnStatement': {
        const call = this.#callOf(up);
        const parts = call || !this.#touches(node) ? null : this.#partsOf(node);
        if (parts) return into(parts);
        if (!call && this.#touches(node)) unclear('a result that changes the state');
        if (!call) break;
        if (!node.argument) return call.result ? unclear('a part that says no next one') : call.up;
        const { result } = call;
        const does = this.#once(
          'result',
          node,
          () => statement(result ? { type: 'AssignmentExpression', operator: '=', left: result, right: node.argument } : node.argument), // prettier-ignore
        );
        return { list: [does], at: 0, up: call.up };
      }
      case 'BreakStatement':
      case 'ContinueStatement': {
        if (node.label && !this.labels.includes(node.label.name)) break; // Further out, where it still leads
        if (node.type === 'ContinueStatement') return end({ go: this.#next(held) });
        let to = node.label ? null : up;
        while (to && !to.isSwitch) to = to.up;
        return to ? to.up : end({ go: this.#leave(held) });
      }
      case 'Rest':
        block.body.push(this.#restWritten(node, held));
        return node.target ? undefined : end({ stop: '' });
      default:
        if (this.#touches(node)) unclear(`the state changes inside of a ${node.type}`);
    }
    block.body.push(this.#written(node, held));
    return isJump(node) ? end({ stop: '' }) : undefined;
  }
  // What follows in a switch for a value, or null.
  #caseOf({ cases }, value, held) {
    let n = -1;
    for (const [at, { test }] of cases.entries()) {
      const known = test ? this.#known(test, held) : null;
      if (test && !known) return null;
      if (test && n < 0 && known.v === value) n = at;
    }
    const from = n < 0 ? cases.findIndex((c) => !c.test) : n;
    return from < 0 ? [] : cases.slice(from).flatMap((c) => c.consequent);
  }
  #callOf(place) {
    let p = place;
    while (p && p.result === undefined) p = p.up;
    return p;
  }
  #declare(node, place, held, block) {
    const { of } = this.scope;
    const isState = (d) => d.id.type === 'Identifier' && this.state.has(of.get(d.id));
    const own = node.declarations.filter(isState);
    if (own.length && own.length < node.declarations.length) unclear('a state beside other variables');
    if (own.length) {
      for (const d of own) held.set(of.get(d.id), d.init ? this.run.value(d.init, held) : undefined);
      return place;
    }
    if (this.#touches(node)) {
      const parts = this.#partsOf(node);
      return parts ? { list: parts, at: 0, up: { ...place, isDeciding: false } } : unclear('a variable begins with a change of the state'); // prettier-ignore
    }
    if (node.kind !== 'var' || this.start.functionOf(node) !== this.home) this.#hoist(node);
    block.body.push(this.#written(node, held));
    return undefined;
  }
  // What is declared in a block with let has to be there for all of them. Every round of the loop has variables of its
  // own, which only a function could tell. `var a = (s = 3, b)` and `a = (s = 3, b)` are `s = 3` and then the same with
  // b alone.
  #partsOf(node) {
    return this.#once('parts', node, () => {
      const x = node.type === 'ExpressionStatement' ? node.expression : node;
      const rest = (target, value) => {
        const list = value?.type === 'SequenceExpression' ? value.expressions : [value];
        if (target && this.#isState(target))
          return [...list.slice(0, -1), withParts(x, { right: list.at(-1) })].map(statement);
        return [...list.slice(0, -1).map(statement), { type: 'Rest', of: node, target, value: list.at(-1) }];
      };
      if (x.type === 'VariableDeclaration') {
        const isNamed = x.declarations.every((d) => d.id.type === 'Identifier');
        return isNamed ? x.declarations.flatMap((d) => rest(d.id, d.init)) : null;
      }
      const isEnd = node.type === 'ReturnStatement' || node.type === 'ThrowStatement';
      const isGiven = x.type === 'AssignmentExpression' && x.operator === '=' && x.left.type === 'Identifier';
      const made = isEnd ? rest(null, node.argument) : isGiven ? rest(x.left, x.right) : [];
      return made.length > 1 ? made : null;
    });
  }
  // The rest of such a statement, which has no text of its own.
  #restWritten({ of, target, value }, held) {
    const isVar = of.kind === 'var' && this.start.functionOf(of) === this.home;
    if (of.kind && !isVar) this.#hoist({ declarations: [{ id: target }] });
    if (!value) return isVar ? '' : `${target.name} = undefined;`;
    const text = this.#touches(value) ? this.#carriedOut(value, held) : this.#written(value, held);
    if (!target) return `${of.type === 'ReturnStatement' ? 'return' : 'throw'} (${text});`;
    if (this.#isState(target)) unclear('the next state is not known');
    return `${isVar ? 'var ' : ''}${target.name} = (${text});`;
  }
  #hoist({ declarations }) {
    for (const v of this.scope.variables) {
      if (!v.declared.some((id) => declarations.some((d) => this.start.isInside(id, d.id)))) continue;
      const own = this.start.functionOf(v.declared[0]);
      if ([...v.refs, ...v.writes].some((id) => this.start.functionOf(id) !== own)) unclear('a function keeps a variable of a block'); // prettier-ignore
      const isHere = (w) => [...w.refs, ...w.declared].some((id) => this.start.isInCode(id));
      const isTaken = this.scope.variables.some((w) => w !== v && w.name === v.name && isHere(w));
      if (isTaken) unclear('two variables have the same name');
      this.#hoisted.add(v.name);
    }
  }
  // Whether a condition can only give a value. A name that is declared nowhere can fail, and an operator that makes a
  // number or a text of an object calls what that object says.
  #onlyGives(x) {
    if (/^(Literal|ThisExpression|FunctionExpression|ArrowFunctionExpression)$/.test(x.type)) return true;
    if (x.type === 'Identifier') return !!this.scope.of.get(x) || isAlwaysThere(x.name);
    if (x.type === 'UnaryExpression' && x.operator === 'typeof' && x.argument.type === 'Identifier') return true;
    if (x.type === 'UnaryExpression') return /^(!|void|typeof)$/.test(x.operator) && this.#onlyGives(x.argument);
    if (x.type === 'LogicalExpression' || /^[!=]==$/.test(x.operator))
      return this.#onlyGives(x.left) && this.#onlyGives(x.right);
    return false;
  }
  #fork(test, yes, no, held) {
    if (this.#touches(test)) unclear('a condition changes the state');
    return {
      test: ['js', this.#written(test, held), this.#onlyGives(test)],
      yes: { go: this.#at(yes, held) },
      no: { go: this.#at(no, held) },
    };
  }

  // An expression as a statement. `up` is the place behind it, `deciding` the same as long as no block was chosen.
  #expression(x, up, held, block, deciding = null) {
    const part = this.start.partFor(x.type === 'AssignmentExpression' ? x.right : x, held);
    if (part) {
      this.#leaves.add(part);
      const isValue = part.body.type !== 'BlockStatement';
      const body = this.#once('body', part, () =>
        isValue ? [{ type: 'ReturnStatement', argument: part.body }] : part.body.body,
      );
      return { list: body, at: 0, up, result: x.type === 'AssignmentExpression' ? x.left : null };
    }
    const choice = this.#once('choice', x, () => this.#choiceIn(x));
    const known = choice && (deciding || this.#touches(x)) ? this.#known(choice.test, held) : null;
    if (known && deciding) {
      const way = known.v ? choice.yes : choice.no;
      return way.length ? { list: way, at: 0, up, isDeciding: true } : deciding;
    }
    if (!this.#touches(x)) {
      block.body.push(`${this.#written(x, held, true)};`);
      return undefined;
    }
    const after = (made) => ({ list: made, at: 0, up });
    if (x.type === 'SequenceExpression') return after(this.#once('list', x, () => x.expressions.map(statement)));
    const now = this.#copy(held);
    if (this.start.can(() => this.run.value(x, now))) {
      for (const [v, value] of now) held.set(v, value);
      return undefined;
    }
    const parts = choice ? null : this.#partsOf(x);
    if (parts) return after(parts);
    if (!choice) {
      block.body.push(`(${this.#carriedOut(x, held)});`);
      return undefined;
    }
    if (known) return after(known.v ? choice.yes : choice.no);
    block.end = this.#fork(choice.test, after(choice.yes), after(choice.no), held);
    return null;
  }
  // The first part of an expression that is one of two things: { test, yes: the statement for one, no: for the other
  // }.
  #choiceIn(x) {
    const made = (test, yes, no) => ({ test, yes: yes ? [statement(yes)] : [], no: no ? [statement(no)] : [] });
    if (x.type === 'ConditionalExpression') return made(x.test, x.consequent, x.alternate);
    if (x.type === 'LogicalExpression' && x.operator === '&&') return made(x.left, x.right, null);
    if (x.type === 'LogicalExpression' && x.operator === '||') return made(x.left, null, x.right);
    if (x.type !== 'AssignmentExpression') return null;
    // `a += …` and `a[n] = …` read something first.
    const isRead = x.operator !== '=' || x.left.type !== 'Identifier';
    const found = choiceOf(x.right, isRead ? [x.left] : []);
    if (!found) return null;
    const withPart = (to) => withParts(x, { right: replaced(x.right, found.node, to) });
    return made(found.test, withPart(found.yes), withPart(found.no));
  }

  #known(node, held) {
    try {
      const now = this.#copy(held);
      const v = this.run.value(node, now);
      return this.#keyOf(now) === this.#keyOf(held) ? { v } : null;
    } catch (e) {
      if (e instanceof Unknown) return null;
      throw e;
    }
  }
  // Whether something in it writes the state, or jumps out of it to the switch or the loop.
  #touches(node) {
    if (!this.#touched.has(node))
      this.#touched.set(node, this.#looks(node, { loop: false, choice: false, labels: [] }));
    return this.#touched.get(node);
  }
  #looks(node, inside) {
    if (isFunction(node)) return false;
    if (node.type === 'BreakStatement' || node.type === 'ContinueStatement') {
      if (node.label) return this.labels.includes(node.label.name) && !inside.labels.includes(node.label.name);
      return !inside.loop && !(node.type === 'BreakStatement' && inside.choice);
    }
    if (node.type === 'ReturnStatement' && this.start.inlined.has(this.start.functionOf(node))) return true;
    const target = node.type === 'AssignmentExpression' ? node.left : node.type === 'UpdateExpression' ? node.argument : null; // prettier-ignore
    if (target && [...walk(target)].some((x) => this.#isState(x) && !this.#isIndex(x, target))) return true;
    // A method can change a list, and so can a function that gets it.
    if (/^(Call|New)Expression$/.test(node.type) && this.#givesList(node)) return true;
    const now = {
      loop: inside.loop || EVERY_LOOP.test(node.type),
      choice: inside.choice || node.type === 'SwitchStatement',
      labels: node.type === 'LabeledStatement' ? [...inside.labels, node.label.name] : inside.labels,
    };
    return below(node).some((x) => this.#looks(x, now));
  }
  #isState(x) {
    return x.type === 'Identifier' && this.state.has(this.scope.of.get(x));
  }
  // In `a[s] = 1` and `[a = s] = b` the state is only read.
  #isIndex(x, target) {
    for (let y = x; y !== target; y = this.scope.parents.get(y)) {
      const above = this.scope.parents.get(y);
      if (above.type === 'MemberExpression' && above.computed && above.property === y) return true;
      if (above.type === 'AssignmentPattern' && above.right === y) return true;
    }
    return false;
  }
  #givesList({ callee, arguments: given }) {
    const isList = (x) => x && this.#isState(x) && this.#holdsList(this.scope.of.get(x));
    const call = { callee, arguments: given };
    return (
      given.some((x, n) => isList(x) && !this.start.onlyReads(call, n)) ||
      (isList(callee.object) && !READS_LIST.test(callee.property.name))
    );
  }
  #holdsList(v) {
    return v.init?.type === 'ArrayExpression' || this.start.isWrittenInto(v) || v.writes.some((id) => /^Array/.test(this.scope.parents.get(id)?.right?.type)); // prettier-ignore
  }

  // ---- The text of what stays

  #written(node, held, isStatement = false) {
    const change = this.round.change.fresh();
    const visit = (x) => {
      if (isFunction(x)) return;
      if (![...walk(x)].some((y) => this.#isState(y))) {
        for (const y of below(x)) if (/Statement|Declaration|Declarator/.test(x.type)) visit(y);
        return;
      }
      const isValue = /Expression$|^Identifier$|^TemplateLiteral$/.test(x.type);
      const known = isValue && this.#known(x, held);
      if (known && (known.v === null || typeof known.v !== 'object')) {
        change.set(x, () => (typeof known.v === 'number' && known.v < 0 ? `(${written(known.v)})` : written(known.v)));
        return;
      }
      if (x.type === 'Identifier') unclear('the state is given away');
      for (const y of below(x)) visit(y);
    };
    visit(node);
    for (const [id, name] of this.renamed ?? []) change.set(id, () => name);
    this.#withoutLet(node, change);
    // `function () {}` or `{}` cannot begin a statement.
    const text = change.of(node);
    return isStatement && /^(function|class|let|async|\{)/.test(bare(text)) ? `(${text})` : text;
  }
  // An expression that also sets the state somewhere inside, such as `f(a, (s = 3, b))`: the state changes in `held`,
  // and the text is that of the rest. Only what certainly runs is carried out, in the order in which it runs.
  #carriedOut(node, held) {
    const change = this.round.change.fresh();
    const visit = (x) => {
      if (!this.#touches(x)) {
        const text = this.#written(x, held);
        change.set(x, () => text);
        return;
      }
      const isWrite = x.type === 'AssignmentExpression' && [...walk(x.left)].some((y) => this.#isState(y));
      if (isWrite || x.type === 'UpdateExpression') {
        const value = this.run.value(x, held);
        if (value !== null && typeof value === 'object') unclear('a list is given away');
        change.set(x, () => `(${written(value)})`);
        return;
      }
      if (/^(Conditional|Logical|Yield|Await)Expression$/.test(x.type) || x.optional)
        unclear('the next state is not known');
      if (x.type === 'SequenceExpression') {
        const isOnlyState = (y) => this.#touches(y) && this.start.can(() => this.run.value(y, this.#copy(held)));
        const rest = x.expressions.filter((y, n) => {
          if (n === x.expressions.length - 1 || !isOnlyState(y)) return visit(y) || true;
          this.run.value(y, held);
          return false;
        });
        // `(0, a.b)()` calls without an object.
        const isCallee = this.scope.parents.get(x)?.callee === x && rest.length === 1;
        change.set(x, () => `(${isCallee ? '0, ' : ''}${rest.map((y) => change.of(y)).join(', ')})`);
        return;
      }
      for (const y of below(x)) visit(y);
    };
    visit(node);
    return change.of(node);
  }
  // `let a = 1` in a case gives a value to a variable that is declared for all blocks.
  #withoutLet(node, change) {
    if (node.type !== 'VariableDeclaration') return;
    if (node.kind === 'var' && this.start.functionOf(node) === this.home) return;
    change.set(node, () => {
      const given = node.declarations.map((d) => {
        const value = d.init ? change.of(d.init) : 'undefined';
        return d.id.type === 'Identifier' ? `${d.id.name} = ${value};` : `(${change.of(d.id)} = ${value});`;
      });
      return given.join('\n');
    });
  }
}
