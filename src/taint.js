// Follows values from what the browser told a script to what the script handed out, over a recording of every bytecode
// (engine/v8/steps.h). docs/TAINT.md says what is followed and what is not.
//
// Nothing is guessed: a text is only split into pieces when the pieces put together give exactly the text V8 had.
// Otherwise the whole text counts as made of everything that went into it.
import { Buffer } from './platform.js';
import { OTHER, Ref, Shadow, stepsOf } from './shadow.js';

// Functions of the language that ask nobody: what they give is made of what they were given.
const PASSES = new Set(
  `[Symbol.iterator] abs acos acosh apply Array asin asinh at atan atan2 atanh atob bind Boolean btoa call cbrt ceil
  charAt charCodeAt clz32 codePointAt concat cos cosh decode decodeURIComponent encode encodeURI encodeURIComponent endsWith
  entries escape exec exp expm1 filter find flat floor forEach from fromCharCode fromCodePoint fromEntries fround get
  has hasOwnProperty hypot imul includes indexOf isArray isNaN join keys lastIndexOf log log10 log1p log2 map match max min normalize Number
  Object of padEnd padStart parse parseFloat parseInt pow reduce repeat replace replaceAll reverse round sign sin sinh
  slice some sort split sqrt startsWith String stringify substr substring tan tanh test toFixed toLowerCase toString
  toUpperCase trim trunc unescape valueOf values`.split(/\s+/),
);
// And those that change the list they are called on.
const CHANGES = new Set('add copyWithin delete fill next pop push reverse set shift sort splice unshift'.split(' '));
const NONE = new Map();
// Bytecodes that Shadow has no formula for, but whose result is made of what they were given.
const OPAQUE = /^(GetIterator|CloneObject|InvokeIntrinsic|CallRuntime|ToString|ToObject|Construct\w*)$/;
// Classes of the language. What they are given goes nowhere, and what they make holds nothing else.
const PLAIN =
  /^(\w*Array|ArrayBuffer|SharedArrayBuffer|DataView|Date|\w*Error|Map|Set|WeakMap|WeakSet|WeakRef|Object|Proxy|RegExp|Promise|String|Number|Boolean|Function)$/;
// Classes of the browser that only hold what they are given.
const HOLDS = /^(Blob|File|FormData|Headers|Request|Response|TextDecoder|TextEncoder|URL|URLSearchParams)$/;
const NESTED = 300; // Texts made of characters of texts made of characters...
// The interface of an object of the browser, such as Navigator.
const interfaceOf = (v) => (v instanceof Ref && v.what === 'object' ? v.about : '');
const isList = (v) => v instanceof Ref && /^(Array|typed)$/.test(v.what);

// Records of one thread: numbers of functions and objects are only valid inside it.
export const threadsOf = (records) => [
  ...new Set(records.filter((r) => r.kind === 'Steps').map((r) => `${r.process}:${r.stream}`)),
];

// What reached the outside. Each: { step, to, argument, path, pieces }, `pieces`: [{ text, from }] in order. `from`
// maps the name of each source to 'value' (it went into the calculation) or 'choice' (it only picked what was read).
//
// `wanted(handed)` picks those whose pieces also get `steps`: the steps of V8, in order, that made this piece or something
// else of nothing but its sources. That costs memory, so it is only noted when it is asked for.
export function follow(records, thread = threadsOf(records)[0], { wanted } = {}) {
  const mine = records.filter((r) => `${r.process}:${r.stream}` === thread);
  const taint = new Taint(mine, wanted);
  taint.shadow.run(stepsOf(mine));
  return { handed: taint.handed, read: taint.read, steps: taint.shadow.steps, odd: taint.shadow.odd };
}

// A literal, or `new` of a class of the browser: src/shadow.js shows them as calls.
const isNew = ({ op, name }) => op === 'call' && (name === 'fresh' || name === 'new');

class Taint {
  handed = [];
  read = new Map(); // Name of a source -> the V8 steps at which it was read
  #when = new WeakMap();
  #fields = new Map(); // Object -> key -> node, as the script wrote them
  #touched = new Map(); // Object -> the last built-in call that made it or could have changed it
  #by = new WeakMap(); // A read nobody wrote here -> that call
  #sources = new WeakMap();
  #letters = new WeakMap(); // Text -> the sources of each of its characters
  #nested = 0;
  #wanted;

  constructor(records, wanted) {
    this.#wanted = wanted;
    const seen = (node) => {
      if (wanted) node.step ??= this.shadow.steps;
    };
    this.shadow = new Shadow(records, {
      load: (node, object, key) => {
        seen(node);
        this.#load(node, object, key);
      },
      write: (cell, node, object, key) => {
        seen(node);
        this.#write(node, object, key);
      },
      put: (frame, name, node) => seen(node),
      call: (node) => {
        seen(node);
        this.#call(node);
      },
      at: (step, frame, instruction) => this.#at(frame, instruction),
    });
  }

  // Takes what such a bytecode is given, and what it gave when the function goes on.
  #at(frame, { name, operands }) {
    const { opaque: given } = frame;
    frame.opaque = null;
    if (given) {
      const { acc } = frame;
      if (acc.v instanceof Ref) this.#touched.set(acc.v.id, given);
      else if (acc.op === 'given') this.#by.set(acc, given);
    }
    if (!OPAQUE.test(name)) return;
    const held = (register) => frame.regs.get(register)?.node;
    const [first, second, count] = operands;
    const [, kind, n] = /^(\D+)(\d+)$/.exec(second) ?? [];
    const row =
      kind && Number.isInteger(count) ? Array.from({ length: count }, (_, k) => held(kind + (Number(n) + k))) : [];
    const args = [...row, held(first), name === 'ToString' || name === 'ToObject' ? frame.acc : null].filter(Boolean);
    frame.opaque = { op: 'made', name, args, v: OTHER };
    this.sources(frame.opaque); // Now, as with a call
    const made = held(first)?.v;
    if (/^Construct/.test(name) && made instanceof Ref && made.what === 'native' && !PLAIN.test(made.about))
      row.forEach((arg, k) => arg && this.#hand(`new ${made.about}`, arg, k));
  }

  #load(node, { v }, key) {
    this.#when.set(node, this.shadow.steps);
    if (node.op !== 'cell' || node.from || !(v instanceof Ref) || this.#by.has(node)) return;
    const call = this.#touched.get(v.id);
    if (call) this.#by.set(node, call);
    // What was read there was there, though nobody saw it being put there: an object inside a literal.
    if (node.v instanceof Ref && !this.#fields.get(v.id)?.has(key.v)) this.#put(v.id, key.v, node);
  }
  #put(id, key, node) {
    if (!this.#fields.has(id)) this.#fields.set(id, new Map());
    this.#fields.get(id).set(key, node);
  }
  #write(node, object, key) {
    const { v } = object;
    if (!(v instanceof Ref)) return;
    this.#put(v.id, key.v, node);
    // Setting a property of a browser object, such as document.cookie, hands the value out.
    if (interfaceOf(v)) this.#hand(`${v.about}.${String(key.v)} =`, node, 0);
  }
  #call(node) {
    this.#when.set(node, this.shadow.steps);
    // A new object holds nothing yet. What a constructor was given is seen at its bytecode, see #at.
    if (isNew(node)) return;
    // Now, because an object that was given can hold something else later.
    if (node.args.some(({ v }) => v instanceof Ref)) {
      this.sources(node);
      this.#chars(node);
    }
    const { callee, args } = node;
    if (callee.v instanceof Ref && callee.v.what === 'native' && !this.#passes(node))
      args.slice(1).forEach((arg, n) => this.#hand(this.#title(node), arg, n));
    const touch = ({ v }) => {
      if (v instanceof Ref) this.#touched.set(v.id, node);
    };
    touch(node);
    if (!this.#passes(node)) args.forEach(touch);
    else if (CHANGES.has(node.name)) touch(args[0]);
  }
  #passes = ({ name, args }) => (PASSES.has(name) || CHANGES.has(name)) && !interfaceOf(args[0]?.v);
  #title({ name, args }) {
    const self = args[0]?.v;
    const owner = interfaceOf(self) || (self instanceof Ref && self.what === 'native' ? self.about : '');
    return owner ? `${owner}.${name}` : name === 'random' ? 'Math.random' : name;
  }

  #hand(to, node, argument) {
    const put = (path, value) => {
      const pieces = this.pieces(value);
      if (!pieces.some((p) => p.from.size)) return;
      const handed = { step: this.shadow.steps, to, argument, path, pieces };
      if (this.#wanted?.(handed)) this.#addSteps(value, pieces);
      this.handed.push(handed);
    };
    const seen = new Set();
    const visit = (path, value) => {
      const { v } = value;
      if (!(v instanceof Ref) || v.what === 'text') return put(path, value);
      if (seen.has(v.id)) return undefined;
      seen.add(v.id);
      const fields = this.#fields.get(v.id);
      if (!fields) return put(path, value);
      for (const [key, field] of fields) visit([...path, String(key)], field);
      return undefined;
    };
    visit([], node);
  }

  #addSteps(node, pieces) {
    const known = new Map(); // Pieces of the same sources have the same steps
    for (const piece of pieces) {
      if (!piece.from.size) continue;
      const names = [...piece.from.keys()].sort().join('\n');
      if (!known.has(names)) known.set(names, this.#stepsOf(node, piece.from));
      piece.steps = known.get(names);
    }
  }
  #stepsOf(node, from) {
    const steps = new Set();
    const seen = new Set([node]);
    const stack = [node];
    while (stack.length) {
      const top = stack.pop();
      const sources = [...this.sources(top).keys()];
      if (!sources.some((name) => from.has(name))) continue;
      if (top.step !== undefined && sources.every((name) => from.has(name))) steps.add(top.step);
      for (const [input] of this.#inputs(top)) {
        if (seen.has(input)) continue;
        seen.add(input);
        stack.push(input);
      }
    }
    return [...steps].sort((a, b) => a - b);
  }

  // Where a value came from. The chain of a hash is as long as its loop, so this keeps its own stack.
  sources(node) {
    const stack = [node];
    while (stack.length) {
      const top = stack.at(-1);
      if (this.#sources.has(top)) {
        stack.pop();
        continue;
      }
      const letter = this.#letter(top);
      if (letter) {
        this.#sources.set(top, letter);
        continue;
      }
      const inputs = this.#inputs(top);
      const missing = inputs.map(([input]) => input).filter((input) => !this.#sources.has(input));
      // A value that is made of itself, through an object that holds its own maker, adds nothing new.
      const open = missing.filter((input) => !this.#open.has(input));
      if (open.length) {
        this.#open.add(top);
        stack.push(...open);
        continue;
      }
      this.#sources.set(top, this.#join(top, inputs));
      this.#open.delete(top);
      stack.pop();
    }
    return this.#sources.get(node);
  }
  #open = new Set();

  #join(node, inputs) {
    const own = this.#own(node);
    if (own) this.#readAt(own, this.#when.get(node));
    const sets = inputs.map(([input, how]) => [this.#sources.get(input) ?? NONE, how]).filter(([set]) => set.size);
    if (!own && !sets.length) return NONE;
    if (!own && sets.length === 1 && sets[0][1] === 'value') return sets[0][0];
    const all = new Map();
    for (const [set, how] of sets)
      for (const [name, was] of set) {
        const now = how === 'choice' ? 'choice' : was;
        if (all.get(name) !== 'value') all.set(name, now);
      }
    if (own) all.set(own, 'value');
    return all;
  }
  #readAt(name, step) {
    if (!this.read.has(name)) this.read.set(name, new Set());
    if (step !== undefined) this.read.get(name).add(step);
  }
  // The name of what the browser told here, if this is such a place.
  #own(node) {
    if (node.op === 'cell' && !node.from && node.as !== 'char') {
      const [object, key] = node.args;
      const plain = !(node.v instanceof Ref) || node.v.what === 'text';
      const owner =
        object.v instanceof Ref && object.v.what === 'scope' && object.v.about ? 'global' : interfaceOf(object.v);
      return plain && owner && node.v !== undefined ? `${owner}.${String(key.v)}` : null;
    }
    // Better a source without a proper name than one that nobody hears of.
    if (node.op === 'given' && !this.#by.has(node)) return node.v === undefined ? null : `unknown: ${node.what}`;
    if (node.op !== 'call' || node.name === 'fresh' || this.#passes(node)) return null;
    const { v } = node.callee;
    if (isNew(node)) {
      const clock = v.about === 'Date' && !node.args.length;
      return clock || !(PLAIN.test(v.about) || HOLDS.test(v.about)) ? `new ${v.about}` : null;
    }
    return v instanceof Ref && v.what === 'native' ? this.#title(node) : null;
  }
  #inputs(node) {
    const value = (list) => list.filter(Boolean).map((input) => [input, 'value']);
    if (node.op === 'cell') {
      const [object, key] = node.args;
      if (node.as === 'char')
        return [
          [object, 'value'],
          [key, 'choice'],
        ];
      const from = node.from ?? this.#by.get(node);
      return [...value([from]), ...(typeof object.v === 'string' ? value([object]) : []), [key, 'choice']];
    }
    if (node.op === 'given') return value([this.#by.get(node)]);
    if (node.op === 'call' || node.op === 'made')
      return value([...node.args, ...node.args.flatMap((a) => this.#inside(a))]);
    return value(node.args);
  }
  // Everything the script put into an object, also into those inside it.
  #inside({ v }, seen = new Set()) {
    if (!(v instanceof Ref) || seen.has(v.id)) return [];
    seen.add(v.id);
    const fields = [...(this.#fields.get(v.id)?.values() ?? [])];
    return [...fields, this.#touched.get(v.id), ...fields.flatMap((field) => this.#inside(field, seen))];
  }
  // One character of a text has its own sources, not those of the whole text.
  #letter(node) {
    if (node.op !== 'cell' || node.from || this.#nested > NESTED) return null;
    const [object, key] = node.args;
    if (typeof object.v !== 'string' || !(key.v >= 0 && key.v < object.v.length)) return null;
    this.#nested++;
    const from = this.#chars(object)[key.v];
    const chosen = this.sources(key);
    this.#nested--;
    return union(from, asChoice(chosen));
  }

  // Which part of a text came from where.
  pieces(node) {
    const { v } = node;
    if (typeof v !== 'string')
      return [{ text: v instanceof Ref || v === OTHER ? '' : String(v), from: this.sources(node) }];
    const chars = this.#chars(node);
    const out = [];
    for (const [n, from] of chars.entries()) {
      const last = out.at(-1);
      if (last && same(last.from, from)) last.text += v[n];
      else out.push({ text: v[n], from });
    }
    return out;
  }
  // The sources of every single character.
  #chars(node, depth = 0) {
    if (!this.#letters.has(node)) this.#letters.set(node, this.#split(node, depth));
    return this.#letters.get(node);
  }
  #split(node, depth) {
    const { v, op, args } = node;
    const whole = () => Array(v.length).fill(this.sources(node));
    if (depth > 2000 || typeof v !== 'string') return whole();
    const made = this.#rule(node, op, args, depth);
    if (!made) return whole();
    return made.text === v ? made.from : whole();
  }
  #text(node, depth) {
    if (typeof node.v === 'string') return { text: node.v, from: this.#chars(node, depth + 1) };
    if (node.v instanceof Ref || typeof node.v === 'symbol') return null;
    const text = String(node.v);
    return { text, from: Array(text.length).fill(this.sources(node)) };
  }
  #rule(node, op, args, depth) {
    const text = (n) => (n ? this.#text(n, depth) : null);
    const glue = (parts) => (parts.every(Boolean) ? join(parts) : null);
    if (op === '+') return glue(args.map(text));
    if (op === 'cell') {
      if (node.from) return text(node.from);
      const [object, key] = args;
      if (typeof object.v !== 'string' || typeof key.v !== 'number') return null;
      return this.#part(text(object), key.v, key.v + 1, this.sources(key));
    }
    if (op === 'given' && this.#by.get(node)?.name === 'ToString') return text(this.#by.get(node).args.at(-1));
    if (op !== 'call' || !this.#passes(node)) return null;
    const [self, ...given] = args;
    const number = (n, otherwise) => (n === undefined || n.v === undefined ? otherwise : n.v);
    const of = typeof self?.v === 'string' ? text(self) : null;
    switch (node.name) {
      case 'fromCharCode':
        if (!given.every((g) => typeof g.v === 'number')) return null;
        return { text: String.fromCharCode(...given.map((g) => g.v)), from: given.map((g) => this.sources(g)) };
      case 'concat':
        return of && glue([of, ...given.map(text)]);
      case 'charAt':
        return of && this.#part(of, number(given[0], 0), number(given[0], 0) + 1, NONE);
      case 'slice':
      case 'substring': {
        if (!of || [...given].some((g) => typeof g.v !== 'number' && g.v !== undefined)) return null;
        const place = (n) => (node.name === 'slice' && n < 0 ? Math.max(0, of.text.length + n) : n);
        return this.#part(of, place(number(given[0], 0)), place(number(given[1], of.text.length)), NONE);
      }
      case 'toUpperCase':
      case 'toLowerCase':
        return of && { text: of.text[node.name](), from: of.from };
      case 'encodeURIComponent':
      case 'encodeURI': {
        const plain = text(given[0]);
        if (!plain) return null;
        const encode = node.name === 'encodeURI' ? encodeURI : encodeURIComponent;
        const out = { text: '', from: [] };
        for (let n = 0; n < plain.text.length;) {
          const char = String.fromCodePoint(plain.text.codePointAt(n));
          if (!char.isWellFormed()) return null;
          const made = encode(char);
          out.text += made;
          out.from.push(...Array(made.length).fill(plain.from[n]));
          n += char.length;
        }
        return out;
      }
      case 'btoa': {
        const plain = text(given[0]);
        if (!plain) return null;
        // Four characters for three bytes: each holds bits of one or two of them.
        const length = Math.ceil(plain.text.length / 3) * 4;
        const from = Array.from({ length }, (_, n) => {
          const first = Math.floor(n / 4) * 3 + [0, 0, 1, 2][n % 4];
          const second = [first, first + 1, first + 1, first][n % 4];
          return union(plain.from[first] ?? NONE, plain.from[second] ?? NONE);
        });
        return { text: Buffer.from(plain.text, 'latin1').toString('base64'), from };
      }
      case 'join': {
        if (!isList(self?.v)) return null;
        const fields = this.#fields.get(self.v.id);
        if (!fields) return null;
        const between = given[0]?.v === undefined ? ',' : given[0].v;
        if (typeof between !== 'string') return null;
        const parts = [];
        for (let n = 0; fields.has(n); n++) {
          if (n) parts.push({ text: between, from: Array(between.length).fill(this.sources(given[0] ?? self)) });
          parts.push(text(fields.get(n)));
        }
        return glue(parts);
      }
      case 'stringify':
        return given.length === 1 && typeof node.v === 'string'
          ? this.#json(given[0], JSON.parse(node.v), depth)
          : null;
      default:
        return null;
    }
  }
  #part(whole, start, end, chosen) {
    if (!whole || !(start >= 0)) return null;
    const from = whole.from.slice(start, end).map((set) => (chosen.size ? union(set, asChoice(chosen)) : set));
    return { text: whole.text.slice(start, end), from };
  }
  // As JSON.stringify writes it. `is` is what came out. What the script did not write itself while it was watched, such
  // as the constants of a literal, has the sources of the call that made the object, or none.
  #json(node, is, depth) {
    const say = (text, from = NONE) => ({ text, from: Array(text.length).fill(from) });
    if (is === null || typeof is !== 'object') {
      if (typeof is !== 'string' || node?.v !== is) return say(JSON.stringify(is), node ? this.sources(node) : NONE);
      const from = this.#chars(node, depth + 1);
      const parts = [say('"')];
      for (let n = 0; n < is.length;) {
        const char = String.fromCodePoint(is.codePointAt(n));
        parts.push(say(JSON.stringify(char).slice(1, -1), from[n]));
        n += char.length;
      }
      return join([...parts, say('"')]);
    }
    const ref = node?.v instanceof Ref ? node.v : null;
    const fields = ref && this.#fields.get(ref.id);
    const maker = ref && this.#touched.get(ref.id);
    const list = Array.isArray(is);
    const parts = Object.entries(is).flatMap(([key, value], n) => {
      const field = fields?.get(list ? Number(key) : key) ?? maker;
      const before = `${n ? ',' : ''}${list ? '' : `${JSON.stringify(key)}:`}`;
      return [say(before), this.#json(field, value, depth + 1)];
    });
    return join([say(list ? '[' : '{'), ...parts, say(list ? ']' : '}')]);
  }
}

const join = (parts) => ({ text: parts.map((p) => p.text).join(''), from: parts.flatMap((p) => p.from) });
const asChoice = (set) => new Map([...set.keys()].map((name) => [name, 'choice']));
const same = (a, b) => a === b || (a.size === b.size && [...a].every(([name, how]) => b.get(name) === how));
function union(a, b) {
  if (a === b || !b.size) return a;
  if (!a.size) return b;
  const all = new Map(a);
  for (const [name, how] of b) if (all.get(name) !== 'value') all.set(name, how);
  return all;
}
