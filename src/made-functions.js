// Functions that a handler makes while the program runs, such as the one in `x.filter((one) => one > y)`. It uses
// variables of the handler, so in the code of the program it is made of their values: `make328(r1)`, with
// `const make328 = (y) => (one) => one > y;` before the program. What it does when a function of the language calls it
// is not a part of the instruction: that was decided by what is in the list, and is another thing for another list.
//
// The trace knows variables that functions share by the number of their scope and their place in it, and the text of
// the script knows their names. V8 gives them their places in the order of the text, which brings the two together. The
// bytecodes of the function have to use exactly those places in the same way, or nothing is said.
import { callsAtOnce, isClosed, methodText } from './named-functions.js';
import { Ref } from './shadow.js';
import { isFunction, parse, scopesOf, walk } from './scopes.js';
import { isAlwaysThere, isStandard } from './standard.js';

const MOST_TEXT = 2e6; // Characters of a script that is parsed for this
const MOST_MADE = 100_000; // Functions whose scopes are kept
const FIRST_SLOT = 2; // Behind the description of a scope and the scope around it
const BOX = 'box'; // Holds the variables that such a function changes

const HEAD = /^(async\s+)?function\s*\*?\s*[\w$]*\s*$/;
// V8 has a function begin at its parameters.
const beginsAt = (node, start, text) => {
  const head = text.slice(node.start, start);
  if (node.type === 'ArrowFunctionExpression') return /^(async\s*)?$/.test(head);
  return HEAD.test(head) || (!head && node.type === 'FunctionExpression'); // A method begins there itself
};

// What the functions of one script use from outside of them.
class Script {
  constructor(text) {
    this.text = text;
    this.about = scopesOf(parse(text));
    this.functions = new Map(); // Where one ends -> those that end there
    for (const node of this.about.parents.keys())
      if (isFunction(node)) this.functions.set(node.end, [...(this.functions.get(node.end) ?? []), node]);
  }
  at({ start, end }) {
    return (this.functions.get(end) ?? []).find((node) => node.start <= start && beginsAt(node, start, this.text));
  }
  // The function that a node stands in. A class is refused: its fields and blocks are functions of their own.
  around(node) {
    let up = this.about.parents.get(node);
    while (up && !isFunction(up) && !/^Class/.test(up.type)) up = this.about.parents.get(up);
    return up ?? null;
  }
  loopsAround(node) {
    const out = [];
    for (let up = this.about.parents.get(node); up && !isFunction(up); up = this.about.parents.get(up))
      if (/^(For|While|DoWhile)/.test(up.type)) out.push(up);
    return out;
  }
  // The variables of a scope that functions inside of it use, in the order in which V8 gives them their places.
  shared(scope) {
    if (scope.node.type === 'CatchClause') return [...scope.names.values()];
    const own = isFunction(scope.node) ? scope.node : this.around(scope.node);
    const all = [...scope.names.values()].filter((v) => [...v.refs, ...v.writes].some((id) => this.around(id) !== own));
    const params = all.filter((v) => v.kind === 'param').reverse();
    const name = all.filter((v) => v.kind === 'name');
    return [...params, ...all.filter((v) => !params.includes(v) && !name.includes(v)), ...name];
  }
  // Whether V8 gives the variables of a function other places than shared() says: `this` and `arguments` that functions
  // inside of it share have one too, and values for missing arguments have a scope of their own.
  #isOdd(fn) {
    if (!this.#odd.has(fn)) this.#odd.set(fn, this.#asksIfOdd(fn));
    return this.#odd.get(fn);
  }
  #odd = new Map();
  #asksIfOdd(fn) {
    if (fn.params.some((p) => p.type !== 'Identifier')) return true;
    for (const x of walk(fn)) {
      if (/^Class/.test(x.type)) return true;
      const isArguments = x.type === 'Identifier' && x.name === 'arguments' && !this.about.of.get(x);
      if (!isArguments && !/^(ThisExpression|Super|MetaProperty)$/.test(x.type)) continue;
      let holder = this.around(x);
      const isDirect = holder === fn;
      while (holder && holder !== fn && holder.type === 'ArrowFunctionExpression') holder = this.around(holder);
      if (holder === fn && (isArguments || !isDirect)) return true;
    }
    return false;
  }
  // The scopes around a function that hold such variables, the innermost first. Null where V8 makes others.
  outside(node) {
    const out = [];
    const seen = new Set([node]);
    const inner = this.about.scopes.get(node);
    for (let s = inner?.above; s?.above; s = s.above) {
      if (seen.has(s.node)) continue;
      seen.add(s.node);
      if (/^Class/.test(s.node.type) || (isFunction(s.node) && this.#isOdd(s.node))) return null;
      const shared = this.shared(s);
      // Without strict rules, a function in a block has a variable in the function around it as well.
      if (!isFunction(s.node) && [...s.names.values()].some((v) => v.kind === 'function')) return null;
      if (shared.length) out.push(shared);
    }
    return out;
  }
}

// The variables that bytecodes use outside of their function: Map "scope:place" -> { isConstant, isWritten }. Scopes
// are counted from the one that the function was made in. `inner(code, n)` gives the function that a constant stands
// for.
function usedOutside(code, inner, out = new Map(), above = 0) {
  let open = 0;
  const kept = new Map(); // Register -> how many scopes were open when it got one
  for (const { name, operands: o } of code.at.values()) {
    if (name === 'PushContext') kept.set(o[0], open++);
    else if (name === 'PopContext') open = kept.get(o[0]) ?? 0;
    else if (name === 'CreateClosure') {
      const made = inner(code, o[0]);
      if (made) usedOutside(made, inner, out, above + open);
    }
    const [, does, isConstant, isCurrent] = /^(Lda|Sta)(Immutable)?(Current)?ContextSlot/.exec(name) ?? [];
    if (!does) continue;
    const from = isCurrent || o[0] === '<context>' ? open : (kept.get(o[0]) ?? NaN);
    const level = (isCurrent ? 0 : o[2]) - from - above;
    if (!(level >= 0)) continue;
    const key = `${level}:${isCurrent ? o[0] : o[1]}`;
    const was = out.get(key) ?? { isConstant: true, isWritten: false };
    const isRead = does === 'Lda';
    out.set(key, {
      isConstant: was.isConstant && (!isRead || !!isConstant),
      isWritten: was.isWritten || !isRead,
    });
  }
  return out;
}

// A list or a long text that no instruction has read out of its registers or made: the interpreter had it from the
// beginning. `known`: place of a variable -> whether that held for what a handler put there. A loop makes the shadow
// forget where a value is from.
const LONG = 200; // Characters
function isOfInterpreter({ v, ...node }, known) {
  const isObject = v instanceof Ref && !/^(function|native|bound|scope)$/.test(v.what);
  if (!isObject && !(typeof v === 'string' && v.length > LONG)) return false;
  let at = node;
  while (at?.op === 'cell') {
    if (at.from) at = at.from;
    else if (known.has(at.cell)) return known.get(at.cell);
    else if (at.args[1].op !== 'const') return false;
    else at = at.args[0];
  }
  return at?.op !== 'call';
}

// What such a function does is spread over several calls, or done by the language without a bytecode for each step. A
// call of it stays a call, whoever makes it.
const isWhole = (node) =>
  [...walk(node)].some((x) => /^(ForIn|Class)/.test(x.type) || (isFunction(x) && (x.generator || x.async)));

export class MadeFunctions {
  #scripts;
  #codes;
  #byNumber; // The one with a number, which is not the one the trace has for it: see numberLike()
  #byPlace = new Map(); // What a function object says of itself -> its code
  #parsed = new Map(); // Number of a script -> Script, or null
  #known = new Map(); // Number of a function -> what is known of it, or null
  #closed = new Map(); // The same -> whether it does the same wherever it stands
  #refused = new Set(); // Numbers of functions that are a part of the interpreter
  #calls = new Map(); // Number of one -> the numbers of others that it called
  #made = new Map(); // Number of a function object -> { code, scopes: level -> number of the scope, … }
  #around = new Map(); // Number of a handler and level -> number of the scope
  #origins = new Map(); // Place of a variable -> whether what a handler put there belongs to the interpreter
  #isSettled = false;
  constructor(records) {
    this.#scripts = records.filter((r) => r.kind === 'ScriptCompiled' && typeof r.fields.source === 'string');
  }
  /** `codes`: all functions of the trace. */
  watch(codes) {
    if (this.#codes) return;
    this.#codes = codes;
    this.#byNumber = new Map([...codes.values()].reverse().map((code) => [code.number, code])); // The first of copies
  }
  codeOf(v) {
    if (v?.what !== 'function') return undefined;
    if (!this.#byPlace.has(v.about))
      this.#byPlace.set(
        v.about,
        [...this.#codes.values()].find((c) => `${c.script}:${c.start}` === v.about),
      );
    return this.#byPlace.get(v.about);
  }
  #scriptOf(code) {
    const key = String(code.script ?? '');
    if (!this.#parsed.has(key)) {
      const from = this.#scripts.find(({ fields: f }) => f.script === undefined || String(f.script) === key);
      const text = from?.fields.source ?? '';
      let script = null;
      try {
        if (text && text.length <= MOST_TEXT) script = new Script(text);
      } catch {
        // Not every text that V8 ran is one that the parser knows
      }
      this.#parsed.set(key, script?.about.isOpen ? null : script);
    }
    return this.#parsed.get(key);
  }
  /** { text, takes: [{ name, level, slot, isWritten }], isAtOnce }, or null if it has to be left as it is. */
  of(code) {
    if (!this.#known.has(code.number)) this.#known.set(code.number, this.#read(code));
    return this.#known.get(code.number);
  }
  #read(code) {
    const script = code.start > 0 ? this.#scriptOf(code) : null;
    const node = script?.at(code);
    if (!node || !/(Expression|^FunctionDeclaration)$/.test(node.type)) return null;
    const { of, parents } = script.about;
    // `this` of an arrow function is the one around it.
    const isOwn = (x) => {
      for (let up = parents.get(x); up; up = parents.get(up)) {
        if (isFunction(up) && up.type !== 'ArrowFunctionExpression') return true;
        if (up === node) return false;
      }
      return false;
    };
    const uses = new Map(); // Variable -> the names in this function that stand for it
    for (const x of walk(node)) {
      if (x.type === 'Super' || (/^(ThisExpression|MetaProperty)$/.test(x.type) && !(node !== x && isOwn(x))))
        return null;
      if (!of.has(x)) continue;
      const v = of.get(x);
      if (!v) {
        if (x.name === 'arguments' ? !isOwn(x) : !isStandard(x.name) && !isAlwaysThere(x.name)) return null;
      } else if (!v.declared.some((d) => d.start >= node.start && d.end <= node.end))
        uses.set(v, [...(uses.get(v) ?? []), x]);
    }
    const parent = parents.get(node);
    const isArgument = /^(Optional)?CallExpression$/.test(parent.type) && parent.callee !== node;
    const isAtOnce = isArgument && !node.async && !node.generator && callsAtOnce(parent.callee.property?.name);
    const takes = this.#placesOf(script, code, node, uses, isAtOnce);
    return takes && { text: this.#textOf(script, node, takes, uses), takes, isAtOnce, isWhole: isWhole(node) };
  }
  #placesOf(script, code, node, uses, isAtOnce) {
    const outside = script.outside(node);
    if (!outside) return null;
    const byStart = (n) => [...this.#codes.values()].find((c) => c.script === code.script && c.start === n);
    const seen = usedOutside(code, (c, n) => byStart(c.constants[n]?.function));
    const takes = [];
    for (const [variable, names] of uses) {
      const level = outside.findIndex((shared) => shared.includes(variable));
      if (level < 0) return null; // A variable of the page
      const slot = FIRST_SLOT + outside[level].indexOf(variable);
      const place = seen.get(`${level}:${slot}`);
      const isWritten = names.some((id) => variable.writes.includes(id));
      const isConstant = !variable.writes.length && variable.kind !== 'function';
      if (!place || place.isWritten !== isWritten || (place.isConstant && !isConstant)) return null;
      if (!this.#isKept(script, node, variable, names, isAtOnce)) return null;
      // Called out of the box, it would get the box as its `this`.
      if (isWritten && names.some((id) => script.about.parents.get(id).callee === id)) return null;
      takes.push({ name: variable.name, level, slot, isWritten, isFixed: !variable.writes.length });
    }
    return seen.size === takes.length ? takes : null;
  }
  // Whether the value that a variable has when the function is made is the one it has for the function from then on.
  // For one that changes it, whether nobody else looks at it before the call is over.
  #isKept(script, node, variable, names, isAtOnce) {
    const isWritten = names.some((id) => variable.writes.includes(id));
    // Functions inside of this one can be kept by somebody.
    const isOnlyHere = names.every((id) => script.around(id) === node);
    const call = script.about.parents.get(node);
    const isIn = (part, x) => part && x.start >= part.start && x.end <= part.end;
    // What is there before the loop of an interpreter is a register, or the position.
    if (isWritten && script.loopsAround(node).some((loop) => variable.scope.node.start < loop.start)) return false;
    if (isWritten)
      return (
        isAtOnce &&
        isOnlyHere &&
        variable.refs.every((id) => isIn(node, id) || (!isIn(call, id) && script.around(id) === script.around(node)))
      );
    if (!isAtOnce && variable.kind === 'var') return false; // It can get its value later
    if (!variable.writes.length) return true;
    if (isAtOnce && isOnlyHere) return !variable.writes.some((id) => isIn(call, id));
    // Each round of a loop has its own `i`, and what changes it changes that of the next one.
    const loop = variable.scope.node;
    const { update, body } = loop;
    return loop.type === 'ForStatement' && isIn(body, node) && variable.writes.every((id) => isIn(update, id));
  }
  // The text of a function that gives this one for the values of its variables.
  #textOf(script, node, takes, uses) {
    const isMethod = node.type === 'FunctionExpression' && script.text[node.start] === '(';
    const whole = (text) => (isMethod ? methodText(script.text.slice(0, node.start), text) : text);
    const own = script.text.slice(node.start, node.end);
    if (!takes.length) return `() => ${whole(own)}`;
    const taken = new Set([...walk(node)].filter((x) => x.type === 'Identifier').map((x) => x.name));
    let box = BOX;
    for (let n = 2; taken.has(box); n++) box = `${BOX}${n}`;
    const changed = new Set(takes.filter((one) => one.isWritten).map((one) => one.name));
    const parts = [...uses].flatMap(([v, ids]) => (changed.has(v.name) ? ids : [])).sort((a, b) => b.start - a.start);
    let text = own;
    for (const id of parts) {
      const parent = script.about.parents.get(id);
      const isShort = parent.type === 'Property' && parent.shorthand;
      const at = id.start - node.start;
      text = `${text.slice(0, at)}${isShort ? `${id.name}: ` : ''}${box}.${id.name}${text.slice(id.end - node.start)}`;
    }
    const names = takes.filter((one) => !one.isWritten).map((one) => one.name);
    return `(${[...names, ...(changed.size ? [box] : [])].join(', ')}) => ${whole(text)}`;
  }

  // ---- What the first walk sees

  /** Whether calls of the function with these bytecodes stay calls. */
  staysWhole({ number }) {
    return this.asked.has(number) && this.#known.get(number).isWhole;
  }
  callsStay(v) {
    const code = this.codeOf(v);
    return !!code && this.staysWhole(code);
  }
  /** A handler makes a function. `scopes`: numbers of the scopes that the function `frame` found so far. */
  makes(v, frame) {
    const { id } = v;
    const code = this.codeOf(v);
    if (this.#isSettled || !code || !this.of(code)) return;
    if (this.#made.size >= MOST_MADE) return this.refuse(code.number);
    const own = new Map(); // Those that the function has made itself can be others in the next round
    for (const [level, scope] of frame.found ?? []) if (level < 0) own.set(level + frame.inner, scope);
    frame.found ??= new Map();
    this.#made.set(id, {
      code: code.number,
      scopes: own,
      found: frame.found,
      by: frame.made,
      inner: frame.inner,
      maker: frame.itself?.id,
    });
  }
  /** A function begins: is it one of these, or was it called by one? */
  enter(f, caller) {
    const made = this.#made.get(f.itself?.id ?? this.#givenTo(caller?.call, f.code));
    if (made) f.made = made;
    // A method of the script can have the name of one of the language, and keep the function.
    if (made && this.#known.get(made.code).isAtOnce && caller?.call?.callee.v?.what !== 'native')
      this.refuse(made.code);
    const by = caller?.within;
    this.marks(f, caller);
    if (by === undefined || by === f.within) {
      if (by !== undefined && !this.#isInside(f.code, by) && !this.#isClosed(f.code)) this.refuse(by);
      return;
    }
    if (!this.#calls.has(by)) this.#calls.set(by, new Set());
    this.#calls.get(by).add(f.within);
  }
  /** Says of a function that begins in which of these it runs, itself or one of them, or undefined. */
  marks(f, caller) {
    // Also one that something else than a call runs, such as a getter: then nobody knows which object it is.
    f.within = this.#known.get(f.code.number) ? f.code.number : caller?.within;
  }
  // Which function a call of the language runs: the one with this code that it was given. Undefined if there are two.
  #givenTo(call, { script, start }) {
    if (call?.callee?.v?.what !== 'native') return undefined;
    const isIt = ({ v }) => v?.what === 'function' && v.about === `${script}:${start}`;
    const ids = new Set(call.args.filter(isIt).map(({ v }) => v.id));
    return ids.size === 1 ? [...ids][0] : undefined;
  }
  #isInside(code, number) {
    const { script, start, end } = this.#byNumber.get(number);
    return code.script === script && code.start >= start && code.end <= end;
  }
  #isClosed(code) {
    if (!this.#closed.has(code.number)) {
      const script = this.#scriptOf(code);
      const node = script?.at(code);
      this.#closed.set(code.number, !!node && isClosed(script.text.slice(node.start, node.end)));
    }
    return this.#closed.get(code.number);
  }
  /** A scope was used: `level` counts from the one that the function was made in, its own ones are below 0. */
  found(f, level, scope) {
    f.found ??= new Map();
    f.found.set(level, scope);
    if (level < 0) return;
    f.made?.scopes.set(level, scope);
    // The scopes around a handler are the same whenever it runs.
    const outer = f.made ? level - f.made.inner : level;
    const maker = f.made ? f.made.maker : f.itself?.id;
    if (outer >= 0 && maker !== undefined) this.#around.set(`${maker}:${outer}`, scope);
  }
  /** It reads a variable from outside. What holds the registers or the program belongs to the interpreter. */
  reads(f, node) {
    if (f.within !== undefined && isOfInterpreter(node, this.#origins)) this.refuse(f.within);
  }
  /** A handler puts something into a variable that functions share. */
  wrote(cell, node) {
    if (node.v instanceof Ref || node.v?.length > LONG) this.#origins.set(cell, isOfInterpreter(node, this.#origins));
    else this.#origins.delete(cell);
  }
  /** One that does the work of the interpreter: a handler, or one that reads the program. */
  refuse(number) {
    this.#refused.add(number);
  }
  settle(isCopied) {
    this.#isSettled = true;
    for (const { code } of this.#made.values()) if (isCopied(this.#byNumber.get(code))) this.refuse(code);
    for (let more = true; more;) {
      more = false;
      for (const [by, others] of this.#calls)
        if (!this.#refused.has(by) && [...others].some((n) => this.#refused.has(n))) {
          this.refuse(by);
          more = true;
        }
    }
    this.asked = new Set([...this.#made.values()].map(({ code }) => code).filter((n) => !this.#refused.has(n)));
  }

  // ---- What the second one asks

  asked = new Set(); // Numbers of the functions that are such ones
  /** Its variables, [{ name, level, slot, isWritten, isFixed, scope: its number, if anybody saw it }], or null. */
  takesOf({ id }) {
    const made = this.#made.get(id);
    if (!made || !this.asked.has(made.code)) return null;
    return this.#known.get(made.code).takes.map((one) => ({ ...one, scope: this.#scopeOf(made, one.level) }));
  }
  #scopeOf({ scopes, found, by, inner, maker }, level) {
    if (scopes.has(level)) return scopes.get(level);
    const outer = level - inner;
    if (outer < 0) return undefined;
    return found.get(outer) ?? (by ? this.#scopeOf(by, outer) : this.#around.get(`${maker}:${outer}`));
  }
  /** Whether a function that the program holds can be written down. */
  isWritten(v) {
    if (v.what !== 'function') return true;
    const code = this.codeOf(v);
    return !!code && (this.#isClosed(code) || this.asked.has(code.number));
  }
  /** Map from the place of such a function to the text of the one that makes it. */
  texts() {
    const placeOf = ({ script, start }) => `maker:${script ?? ''}:${start}`;
    return new Map([...this.asked].map((n) => [placeOf(this.#byNumber.get(n)), this.#known.get(n).text]));
  }
}
