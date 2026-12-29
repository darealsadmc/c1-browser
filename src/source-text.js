// Writes the calculations behind a text (src/source-slice.js, src/reroll.js) as a small script: a function that is
// given
// the inputs and returns the text.
import { KINDS } from './source-slice.js';

const LEVEL = {
  '**': 13,
  '*': 12,
  '/': 12,
  '%': 12,
  '+': 11,
  '-': 11,
  '<<': 10,
  '>>': 10,
  '>>>': 10,
  '<': 9,
  '>': 9,
  '<=': 9,
  '>=': 9,
  '==': 8,
  '!=': 8,
  '===': 8,
  '!==': 8,
  '&': 7,
  '^': 6,
  '|': 5,
};
const [UNARY, POSTFIX] = [14, 17];
const VARIABLES = ['i', 'j', 'k', 'l', 'm'];
const isMutable = (line) =>
  ['list', 'spread', 'new'].includes(line.op) || (typeof line.v === 'object' && line.v !== null);

class Unwritable extends Error {
  name = 'Unwritable';
}

/** { code, names: input -> its name in the code, literal }. An error named Unwritable: values that cannot be kept. */
export function writeSource({ items, inputs, result }) {
  const writer = new Writer(items, inputs, result);
  return { code: writer.write(), names: writer.inputs, literal };
}

class Writer {
  inputs = new Map();
  #taken = new Set(['made', 'input', 'undefined', 'NaN', 'Infinity', 'arguments', 'eval', ...VARIABLES]);
  #about = new Map(); // Line -> { loops around it, order, uses, name, how it is kept }
  #vars = new Map(); // Loop -> its variable
  #order = 0;

  constructor(items, inputs, result) {
    Object.assign(this, { items, result });
    for (const line of inputs) this.inputs.set(line, this.#nameOf(line.name ?? 'recorded'));
    this.#visit(items, []);
    this.#look(items, []);
    this.#use(result, [], Infinity, { op: 'return' });
    for (const about of this.#about.values()) this.#decide(about);
  }

  // --- Who uses what ---

  #visit(items, loops) {
    for (const item of items) {
      if (item.loop) {
        item.order = this.#order;
        this.#visit(item.body, [...loops, item]);
        item.end = this.#order;
      } else this.#about.set(item, { line: item, loops, order: this.#order++, uses: [], carried: [], far: [] });
    }
  }
  #look(items, loops) {
    for (const item of items) {
      if (item.loop) {
        for (const a of item.limit?.line.args ?? []) this.#use(a, loops, item.order, item);
        this.#look(item.body, [...loops, item]);
      } else for (const a of item.args) this.#use(a, loops, this.#about.get(item).order, item);
    }
  }
  #use(a, loops, order, by) {
    if (a.t) for (const x of a.t) this.#use(x, loops, -1, null);
    if (!a.s || a.s.op === 'input') return;
    const about = this.#about.get(a.s);
    for (const [, n] of a.at ?? [])
      if (n.by && !loops.some((l) => n.by.has(l))) throw new Unwritable('An index from nowhere');
    if (a.back) {
      // What it begins with is written once, in front of the loop.
      const isNew = !about.carried.some((c) => c.loop === a.loop);
      about.carried.push({ back: a.back, loop: a.loop, at: a.at ?? [], seeds: a.seeds, order });
      const outside = loops.slice(0, Math.max(0, loops.indexOf(a.loop)));
      if (isNew) for (const seed of a.seeds) this.#use(seed, outside, a.loop.order, a.loop);
      return;
    }
    if ((a.at ?? []).length) about.far.push({ at: a.at, order });
    about.uses.push({ by, order, loops });
  }

  // How the value of a line is kept: not at all because it stands where it is used, as a constant, as a variable that
  // lives on, or as a list with one entry for each round.
  #decide(about) {
    const { line, loops, uses, carried, far } = about;
    if (line.effect) {
      about.how = uses.length + carried.length ? 'const' : 'nothing';
      if (carried.length || far.length) throw new Unwritable('The result of a change that is used later');
      return;
    }
    const isLast = ([loop, n]) => !n.by && n.c === loop.count - 1;
    const onlyLast = far.every((f) => f.at.every(isLast)) && carried.every((c) => c.back === 1 && c.at.every(isLast));
    if (carried.length || far.length) {
      about.how = onlyLast ? 'variable' : 'list';
      if (about.how === 'list' && loops.length !== 1)
        throw new Unwritable('Values of several rounds in loops inside loops');
      about.most = Math.max(0, ...carried.map((c) => c.back));
      // One that is needed again after its new value is there waits for the end of the round.
      about.waits = about.how === 'variable' && carried.some((c) => c.order > about.order && !c.at.length);
      if (about.waits && loops.length !== 1)
        throw new Unwritable('An old value beside a new one in loops inside loops');
      if (carried.some((c) => c.at.length) && uses.some((u) => u.loops.length > loops.length))
        throw new Unwritable('Too deep');
      return;
    }
    const [only] = uses;
    about.how = uses.length === 1 && only.by && this.#mayMove(about, only) ? 'inline' : 'const';
    if (!uses.length) about.how = 'unused';
  }
  // Whether nothing between a line and the only place that uses it changes what it reads.
  #mayMove({ line, order, loops }, use) {
    if (use.loops.length !== loops.length || use.loops.some((l, n) => l !== loops[n])) return false;
    if (isMutable(line) && line.op === 'list') return false;
    const reads = line.args.some((a) => a.s && isMutable(a.s));
    if (!reads && !isMutable(line)) return true;
    for (const { line: other, order: at } of this.#about.values())
      if (at > order && at < use.order && other.effect) return false;
    return !use.by.effect || use.by.op === 'store';
  }

  // --- Writing ---

  #nameOf(text) {
    const words = (
      text
        .split('.')
        .at(-1)
        .match(/[a-z\d]+/gi) ?? ['value']
    ).join(' ');
    const plain = words.replace(/ (\w)/g, (_, c) => c.toUpperCase());
    const start = /^\d/.test(plain) ? `_${plain}` : plain[0].toLowerCase() + plain.slice(1);
    let name = start.slice(0, 30);
    for (let n = 2; this.#taken.has(name) || RESERVED.has(name); n++) name = `${start.slice(0, 30)}${n}`;
    this.#taken.add(name);
    return name;
  }
  #name(about) {
    about.name ??= this.#nameOf(HINTS.find(([is]) => is(about))[1]);
    return about.name;
  }
  write() {
    const names = [...this.inputs.values()];
    const body = this.#block(this.items, []);
    const result = this.#text(this.result, 0);
    const tables = [...this.#constants].map(([text, name]) => `  const ${name} = ${text};`);
    return [
      `function made(${names.length ? `{ ${names.join(', ')} }` : ''}) {`,
      ...tables,
      ...body,
      `  return ${result};`,
      '}',
    ].join('\n');
  }
  #block(items, loops) {
    const pad = '  '.repeat(loops.length + 1);
    const out = [];
    const late = [];
    for (const item of items) {
      if (item.loop) {
        out.push(...this.#before(item, pad, loops), ...this.#loop(item, pad, loops));
        continue;
      }
      const about = this.#about.get(item);
      if (about.how === 'inline' || about.how === 'unused') continue;
      const text = this.#line(item, 0);
      if (about.how === 'nothing') out.push(`${pad}${text};`);
      else if (about.how === 'const') out.push(`${pad}const ${this.#name(about)} = ${text};`);
      else if (about.how === 'list')
        out.push(
          `${pad}${this.#name(about)}[${this.#index({ c: about.most, by: new Map([[loops.at(-1), 1]]) })}] = ${text};`,
        );
      else if (about.waits) {
        const next = this.#nameOf(`next ${this.#name(about)}`);
        about.next = next;
        out.push(`${pad}const ${next} = ${text};`);
        late.push(`${pad}${about.name} = ${next};`);
      } else out.push(`${pad}${this.#name(about)} = ${text};`);
    }
    for (const item of items) if (!item.loop) this.#about.get(item).next = null;
    return [...out, ...late];
  }
  #loop(loop, pad, loops) {
    const variable = VARIABLES[loops.length];
    if (!variable) throw new Unwritable('Too many loops inside each other');
    this.#vars.set(loop, variable);
    const { limit } = loop;
    loop.from = limit?.first ?? startOf(loop);
    const end = limit ? `${limit.op} ${this.#line(limit.line, LEVEL['<'] + 1)}` : `< ${loop.from + loop.count}`;
    const head = `for (let ${variable} = ${loop.from}; ${variable} ${end}; ${variable}++) {`;
    return [`${pad}${head}`, ...this.#block(loop.body, [...loops, loop]), `${pad}}`];
  }
  // Variables and lists that a loop writes into begin in front of it.
  #before(loop, pad, loops) {
    const out = [];
    for (const about of this.#about.values()) {
      if (!about.loops.includes(loop) || !['variable', 'list'].includes(about.how)) continue;
      const mine = about.carried.filter((c) => c.loop === loop);
      const isOutermost = about.loops[loops.length] === loop && !about.isDeclared;
      if (about.how === 'list') {
        const seeds = Array.from({ length: about.most }, (_, n) => {
          for (const c of mine)
            if (n - about.most + c.back >= 0 && n - about.most + c.back < c.back)
              return c.seeds[n - about.most + c.back];
          return null;
        });
        out.push(`${pad}const ${this.#name(about)} = [${seeds.map((s) => (s ? this.#text(s, 0) : '')).join(', ')}];`);
        about.isDeclared = true;
        continue;
      }
      const [first] = mine;
      if (!first) {
        // Carried by a loop further inside, or only needed afterwards.
        const isOwn =
          isOutermost &&
          !about.carried.some(
            (c) => c.loop !== loop && !loops.includes(c.loop) && !c.at.length && !needsOuter(c, about),
          );
        if (isOutermost && (isOwn || about.far.length)) out.push(`${pad}let ${this.#name(about)};`);
        else continue;
        about.isDeclared = true;
        continue;
      }
      const [seed] = first.seeds;
      // The value that the variable has anyway.
      const isItself = seed.s === about.line && about.isDeclared;
      if (isItself) continue;
      const text = this.#text(seed, 0);
      out.push(
        about.isDeclared ? `${pad}${this.#name(about)} = ${text};` : `${pad}let ${this.#name(about)} = ${text};`,
      );
      about.isDeclared = true;
    }
    return out;
  }

  #index({ c, by }) {
    let base = c;
    const parts = [];
    for (const [loop, step] of by ?? []) {
      base -= loop.from * step;
      const name = this.#vars.get(loop);
      parts.push(step === 1 ? name : `${name} * ${step}`);
    }
    if (!parts.length) return literal(base);
    const text = parts.join(' + ');
    return base ? `${text} ${base < 0 ? '-' : '+'} ${Math.abs(base)}` : text;
  }
  #text(a, level) {
    if ('c' in a) {
      const text = this.#index(a);
      const isSum = a.by?.size && /[ ]/.test(text);
      return (isSum && level > LEVEL['+']) || (level > UNARY && /^-|^\d+$/.test(text)) ? `(${text})` : text;
    }
    if (a.t) return this.#table(a);
    if (a.s.op === 'input') return this.inputs.get(a.s);
    const about = this.#about.get(a.s);
    if (about.how === 'inline') return this.#line(a.s, level);
    const name = this.#name(about);
    if (about.how !== 'list') return about.next && !a.back ? about.next : name;
    const [[loop, n]] = a.at?.length ? a.at : [[about.loops[0], { c: 0, by: new Map([[about.loops[0], 1]]) }]];
    void loop;
    return `${name}[${this.#index({ c: n.c + about.most - (a.back ?? 0), by: n.by })}]`;
  }
  // Another value in each round. Constants stand in front of everything, once.
  #table({ t, loop }) {
    const at = (list) => {
      const turn = turnOf(list);
      const isTurning = turn < list.length;
      const index = this.#index({ c: 0, by: new Map([[loop, 1]]) });
      const text = isTurning ? `${/ /.test(index) ? `(${index})` : index} % ${turn}` : index;
      return `${this.#constant(list.slice(0, turn))}[${text}]`;
    };
    if (t.every((x) => 'c' in x && !x.by)) return at(t.map((x) => literal(x.c)));
    const [{ s }] = t;
    const isOneList =
      s &&
      this.#about.get(s)?.how === 'list' &&
      t.every((x) => x.s === s && !x.back && x.at?.length === 1 && !x.at[0][1].by);
    if (isOneList) {
      const { most } = this.#about.get(s);
      return `${this.#name(this.#about.get(s))}[${at(t.map((x) => literal(x.at[0][1].c + most)))}]`;
    }
    return `[${t.map((x) => this.#text(x, 1)).join(', ')}][${this.#index({ c: 0, by: new Map([[loop, 1]]) })}]`;
  }
  #constants = new Map(); // Text -> name
  #constant(list) {
    const text = `[${list.join(', ')}]`;
    if (!this.#constants.has(text)) this.#constants.set(text, this.#nameOf('table'));
    return this.#constants.get(text);
  }
  #line(line, level) {
    const { op, name, args } = line;
    const put = (text, own) => (own < level ? `(${text})` : text);
    const list = (all) =>
      all.map((a, n) => `${line.isSpread && n === all.length - 1 ? '...' : ''}${this.#text(a, 1)}`).join(', ');
    if (op === 'store') return `${this.#text(args[0], POSTFIX)}${this.#member(args[1])} = ${this.#text(args[2], 0)}`;
    if (op === 'item') return `${this.#text(args[0], POSTFIX)}${this.#member(args[1])}`;
    if (op === 'method') return `${this.#text(args[0], POSTFIX)}.${name}(${list(args.slice(1))})`;
    if (op === 'function') return `${name}(${list(args)})`;
    if (op === 'new') return `new ${name}(${list(args)})`;
    if (op === 'encode') return `new TextEncoder().encode(${list(args)})`;
    if (op === 'spread') return `[...${this.#text(args[0], 1)}]`;
    if (op === 'String') return `String(${list(args)})`;
    if (op === 'imul') return `Math.imul(${list(args)})`;
    if (op === 'f32') return `Math.fround(${list(args)})`;
    if (op === 'f64' || op === 'number') return put(`+${this.#text(args[0], UNARY)}`, UNARY);
    if (op === 'list') return written(line, (a) => this.#text(a, 1));
    if (op === 'typeof') return put(`typeof ${this.#text(args[0], UNARY)}`, UNARY);
    const one = { neg: '-', not: '~', '!': '!', bool: '!!' }[op];
    if (one) return put(`${one}${this.#text(args[0], UNARY + 1)}`, UNARY);
    const cast = {
      i8: ['<< 24 >> 24', 10],
      u8: ['& 255', 7],
      i16: ['<< 16 >> 16', 10],
      u16: ['& 65535', 7],
      i32: ['| 0', 5],
      u32: ['>>> 0', 10],
    }[op];
    if (cast) return put(`${this.#text(args[0], cast[1])} ${cast[0]}`, cast[1]);
    if (op === 'clamped') return `Uint8ClampedArray.of(${list(args)})[0]`;
    if (!(op in LEVEL)) throw new Unwritable(`No text for ${op}`);
    const own = LEVEL[op];
    // The left side of ** may not begin with a sign, and everything else goes from left to right.
    const left = this.#text(args[0], op === '**' ? UNARY + 1 : own);
    return put(`${left} ${op} ${this.#text(args[1], own + 1)}`, own);
  }
  #member(key) {
    if (typeof key.c === 'string' && /^[A-Za-z_$][\w$]*$/.test(key.c)) return `.${key.c}`;
    return `[${this.#text(key, 0)}]`;
  }
}
// After how many entries a list begins again, or its length.
function turnOf(list) {
  for (let n = 1; n <= list.length / 2; n++) if (list.every((x, k) => x === list[k % n])) return n;
  return list.length;
}
const needsOuter = (c, about) => c.seeds[0]?.s === about.line;
// The number a loop begins with, so that most places that count with it are its variable alone.
function startOf(loop) {
  const seen = new Map();
  const visit = (a) => {
    if (a.by?.get(loop) === 1 && a.by.size === 1 && a.c >= 0) seen.set(a.c, (seen.get(a.c) ?? 0) + 1);
    for (const x of a.t ?? a.seeds ?? []) visit(x);
    for (const [, n] of a.at ?? []) visit(n);
  };
  const walk = (items) => {
    for (const i of items) {
      if (i.loop) walk(i.body);
      else i.args.forEach(visit);
    }
  };
  walk(loop.body);
  return [...seen].sort((p, q) => q[1] - p[1])[0]?.[0] ?? 0;
}
const HINTS = [
  [({ line }) => line.op === 'list' && !line.isList && !line.kind, 'object'],
  [({ line }) => isMutable(line), 'list'],
  [({ line }) => typeof line.v === 'string', 'text'],
  [({ how }) => how === 'list', 'all'],
  [() => true, 'x'],
];
const RESERVED = new Set(
  'await break case catch class const continue debugger default delete do else enum export extends false finally for function if implements import in instanceof interface let new null package private protected public return static super switch this throw true try typeof var void while with yield'.split(
    ' ',
  ),
);

export function literal(v) {
  if (typeof v === 'string')
    return JSON.stringify(v).replace(/[\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16)}`);
  if (typeof v !== 'number') return typeof v === 'bigint' ? `${v}n` : String(v);
  if (Object.is(v, -0)) return '-0';
  const isRound = Number.isInteger(v) && Math.abs(v) > 0xffff && Math.abs(v) < 2 ** 32 && v % 1000 !== 0;
  return isRound ? `${v < 0 ? '-' : ''}0x${Math.abs(v).toString(16)}` : String(v);
}
// What stood in a list or an object before.
function written({ first, order, isList, kind, size = 0, entries = [], args }, textOf) {
  const keys = [...new Set([...(order ?? Object.keys(first)), ...entries])];
  const isRow = keys.every((k, n) => k === String(n));
  if (kind)
    return `new ${KINDS[kind].name}(${keys.length ? `[${keys.map((k) => literal(first[k])).join(', ')}]` : size})`;
  const value = (k) => {
    if (entries.includes(k)) return textOf(args[entries.indexOf(k)]);
    return first[k] !== null && typeof first[k] === 'object' ? JSON.stringify(first[k]) : literal(first[k]);
  };
  if (isList && isRow) return `[${keys.map(value).join(', ')}]`;
  const key = (k) => (/^([A-Za-z_$][\w$]*|0|[1-9]\d{0,8})$/.test(k) && k !== '__proto__' ? k : JSON.stringify(k));
  const text = keys.map((k) => `${key(k)}: ${value(k)}`).join(', ');
  return isList ? `Object.assign([], { ${text} })` : text ? `{ ${text} }` : '{}';
}
