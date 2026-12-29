// The verb that takes a WebAssembly module apart. Part of the harness in verbs.js.
import fs from 'node:fs';
import { fromPage } from './untrusted.js';
import { compareModules } from './wasm-compare.js';
import { callsOf, flowOf, unusedIn } from './wasm-graph.js';
import { knownIn, Memory } from './wasm-known.js';
import { isWasm, readModule } from './wasm-module.js';
import { signatureOf } from './wasm-names.js';
import { ReadableModule } from './wasm-readable.js';
import { LIMITS } from './wasm-run.js';
import { inThread } from './wasm-worker.js';

const PARTS = ['summary', 'functions', 'code', 'graph', 'calls', 'compare', 'check', 'run'];
const ROWS = 100;
const LINES = 400;
const SECONDS = 30;
const BYTES = 64; // Of each change in memory
const EXPERIMENT = 'An experiment with chosen inputs, not something that was recorded. The outside is cut off: imports only give what was chosen, or 0'; // prettier-ignore

const COMPARED = [
  'same: the same instructions and numbers, and every function, import, global and piece of data they name belongs to the one in the other module, with the same bytes at the places they name, up to the next place that a function names and at most 4096. A number below 1024 only counts as a place where a load adds it. What is called there has a state of its own',
  'moved: only numbers that can be places in memory are others, and the same bytes stand there. They are listed',
  'unclear: the same instructions, but nothing tells whether what not_compared names belongs together, or whether other_data belongs to what the function reads, as data moved or the place is a number below 1024',
  'changed: anything else. values: other numbers. outside: something else is called or read. other_data: other bytes at a place. alike: the share of equal pieces of three instructions. A pair that is only "much alike" is a guess',
];
const hex = (n) => `0x${n.toString(16).padStart(6, '0')}`;
// A part of a list, and what was left out of it.
const page = (list, after, limit) => ({
  total: list.length,
  rows: list.slice(after, after + limit),
  ...(list.length > after + limit && { more: `after: ${after + limit}` }),
});
const few = (list, most = 12) =>
  list.length > most ? [...list.slice(0, most), `and ${list.length - most} more`] : list;
const valueText = (v) =>
  typeof v === 'bigint' ? `${v}n` : Array.isArray(v) ? v.map(valueText).join(', ') : Object.is(v, -0) ? '-0' : typeof v === 'function' ? 'a function' : String(v); // prettier-ignore
const printed = (bytes) => Buffer.from(bytes).toString('latin1').replace(/[^ -~]/g, '.'); // prettier-ignore

// One module, and what was already found out about it.
export class Module {
  constructor(bytes) {
    this.bytes = bytes;
    this.m = readModule(bytes);
    this.memory = new Memory(this.m);
  }
  #kept = {};
  #once(key, make) {
    return (this.#kept[key] ??= make());
  }
  get known() {
    return this.#once('known', () => knownIn(this.m, this.memory));
  }
  get calls() {
    return this.#once('calls', () => callsOf(this.m));
  }
  get names() {
    return this.readable.names.functions;
  }
  get readable() {
    return this.#once('readable', () => {
      const tables = new Map(this.known.tables.map((t) => [t.address, t.name]));
      const comment = (e) => {
        const address = typeof e.value === 'number' && e.op === 'i32.const' ? e.value >>> 0 : typeof e.value === 'number' ? e.value : null; // prettier-ignore
        if (address === null) return '';
        const text = tables.get(address) ?? this.memory.textAt(address);
        // Whatever stands in a comment must not be able to end it.
        return text === null
          ? ''
          : ` /* ${tables.has(address) ? text : JSON.stringify(text).replaceAll('*/', '*\\/')} */`;
      };
      return new ReadableModule(this.m, { comment });
    });
  }
  nameOf(index) {
    return this.names[index];
  }
  // A function by its number or its name.
  find(word) {
    if (/^\d+$/.test(word)) {
      if (!this.m.functions[word])
        throw new Error(`There is no function ${word}; the last is ${this.m.functions.length - 1}`);
      return Number(word);
    }
    const isIt = (n, f) => n === word || this.m.names.functions?.get(f.index) === word;
    const exported = this.m.exports.find((e) => e.kind === 'function' && e.name === word);
    const found = exported ? [exported] : this.m.functions.filter((f) => isIt(this.names[f.index], f));
    if (found.length !== 1)
      throw new Error(`${found.length || 'No'} functions are called ${word}; give a number, see functions`);
    return found[0].index;
  }
}

const algorithmRow = (a) => ({
  algorithm: a.name,
  confidence: a.sure,
  function: a.function,
  at: hex(a.at),
  signs: a.found,
  ...(a.missing?.length && { missing: a.missing }),
  ...(a.changed.length && { changed: a.changed }),
  ...(a.compared && { compared: a.compared }),
  ...(a.notCompared && { not_compared: a.notCompared }),
});

const tableRow = (t) => ({
  algorithm: t.name,
  confidence: t.sure,
  address: t.address,
  at: hex(t.at),
  used_by: few(t.functions),
  ...(t.changed.length && { changed: t.changed.slice(0, 20) }),
});

const SHOWS = {
  summary(x) {
    const { m, known, calls } = x;
    const own = m.functions.filter((f) => !f.import);
    const imports = m.functions.filter((f) => f.import).map((f) => `${f.index}: ${f.import.module}.${f.import.name} ${signatureOf(f)}`); // prettier-ignore
    const exports = m.exports.map((e) => `${e.name}: ${e.kind} ${e.index}`);
    const notes = [
      ...m.problems.map((p) => `not read: ${p}`),
      ...(known.unread ? [`${known.unread} functions have no readable form, so only constants of 64 bits were looked for in them`] : []), // prettier-ignore
      ...(x.memory.unplaced ? [`${x.memory.unplaced} pieces of data go to a place that is only known when the module runs, so texts and tables in them are not tied to addresses`] : []), // prettier-ignore
    ];
    return {
      size: x.bytes.length,
      functions: own.length,
      not_called: unusedIn(m, calls).length,
      memories: m.memories.map((t) => ({
        pages: t.least,
        ...(t.most !== null && { most: t.most }),
        imported: !!t.import,
      })),
      ...(m.start !== null && { start: m.start }),
      imports: fromPage('script', { values: few(imports, 40) }),
      exports: fromPage('script', { values: few(exports, 40) }),
      algorithms: known.algorithms.slice(0, 40).map(algorithmRow),
      ...(known.algorithms.length > 40 && { algorithms_left_out: known.algorithms.length - 40 }),
      tables: known.tables.map(tableRow),
      libraries: fromPage('script', { values: few(known.libraries.map((l) => `${l.name}${l.version ? ` ${l.version}` : ''} at ${hex(l.at)}`), 40) }), // prettier-ignore
      ...(notes.length && { notes }),
    };
  },
  functions(x, { after, limit = ROWS }) {
    const { calls, callers, indirect, roots } = x.calls;
    const rows = x.m.functions.map((f) => ({
      function: f.index,
      ...(f.import ? { imported: true } : { at: hex(f.at), size: f.end - f.at }),
      data: fromPage('script', { name: x.nameOf(f.index) }),
      signature: signatureOf(f),
      calls: calls[f.index].size,
      called_by: callers[f.index].size,
      ...(indirect[f.index].length && { calls_by_table: indirect[f.index].length }),
      ...(roots.has(f.index) && { reached: fromPage('script', { text: roots.get(f.index) }) }),
    }));
    return page(rows, after, limit);
  },
  code(x, { function: word, after, limit = LINES }) {
    if (word === undefined) {
      const lines = x.readable.script().split('\n');
      const shown = page(lines, after, limit);
      const { refused } = x.readable;
      return {
        note: 'The body of a function that is given `words`, what runtime() of src/wasm-runtime.js makes, and `imports`. With one function, every line has its bytes',
        ...(refused.size && { notes: few([...refused].map(([n, why]) => `function ${n} is not readable: ${why}`)) }),
        total: shown.total,
        code: fromPage('script', { text: shown.rows.join('\n') }),
        ...(shown.more && { more: shown.more }),
      };
    }
    const index = x.find(word);
    const f = x.m.functions[index];
    if (f.import) throw new Error(`Function ${index} is imported, so its code is not in the module`);
    const { lines, why } = x.readable.read(f);
    if (why) throw new Error(`Function ${index} has no readable form: ${why}`);
    const known = x.known.algorithms.filter((a) => a.function === index);
    // A name stands behind the line with its constant, or at the head when that has gone into another line.
    const lineOf = (a) => Math.max(0, lines.findIndex((l) => l.at.includes(a.at))); // prettier-ignore
    const marks = Map.groupBy(known, lineOf);
    const texts = lines.map((l, n) => {
      const mark = (marks.get(n) ?? []).map((a) => `${a.name} (${a.sure})`).join('; ');
      const at = l.at.length ? hex(Math.min(...l.at)) : ''.padEnd(8);
      return `${at}  ${'  '.repeat(l.depth)}${l.text}${mark && ` // ${mark}`}`;
    });
    const shown = page(texts, after, limit);
    return {
      function: index,
      signature: signatureOf(f),
      ...(known.length && { algorithms: known.map(algorithmRow) }),
      total: shown.total,
      code: fromPage('script', { text: shown.rows.join('\n') }),
      ...(shown.more && { more: shown.more }),
    };
  },
  graph(x, { function: word, after, limit = ROWS }) {
    if (word === undefined) throw new Error('graph shows the blocks of one function; give function');
    const index = x.find(word);
    if (x.m.functions[index].import) throw new Error(`Function ${index} is imported, so its code is not in the module`);
    const { blocks, dead } = flowOf(x.m, x.m.functions[index]);
    const to = (w) => `${w.when ? `${w.when}: ` : ''}${w.to === 'end' ? 'end' : hex(w.to)}`;
    const rows = blocks.map((b) => ({
      block: hex(b.from),
      end: hex(b.to),
      instructions: b.count,
      next: b.next.map(to),
    }));
    return { function: index, never_reached: dead, ...page(rows, after, limit) };
  },
  calls(x, { function: word, after, limit = ROWS }) {
    const { calls, callers, indirect, tables, roots } = x.calls;
    const named = (n) => ({ function: n, data: fromPage('script', { name: x.nameOf(n) }) });
    const open = tables.flatMap((t, n) => (t.isKnown ? [] : [n]));
    const notes = open.length ? [`table ${open.join(', ')} can be changed while the module runs, so a call through it can reach more than is shown`] : []; // prettier-ignore
    if (word === undefined) {
      const rows = calls.flatMap((to, n) =>
        [...to].map(([other, at]) => ({ function: n, calls: other, at: at.map(hex) })),
      );
      return {
        ...page(rows, after, limit),
        not_called: few(unusedIn(x.m, x.calls), 50),
        ...(notes.length && { notes }),
      };
    }
    const index = x.find(word);
    const through = callers.flatMap((_, n) => (indirect[n].some((i) => i.possible.includes(index)) ? [n] : []));
    const by = [...callers[index]].map((n) => ({ ...named(n), at: calls[n].get(index).map(hex) }));
    const to = [...calls[index]].map(([n, at]) => ({ ...named(n), at: at.map(hex) }));
    const tabled = indirect[index].map(({ at, possible, ...i }) => ({
      at: hex(at),
      ...i,
      possible: few(possible, 30),
    }));
    return {
      ...named(index),
      ...(roots.has(index) && { reached: fromPage('script', { text: roots.get(index) }) }),
      called_by: page(by, after, limit),
      calls: page(to, after, limit),
      can_be_called_by_table_from: few(through, 50),
      calls_by_table: page(tabled, after, limit),
      ...(notes.length && { notes }),
    };
  },
  compare(x, { against, after, limit = ROWS }, open) {
    if (against === undefined) throw new Error('compare needs a second module; give against');
    const y = open(against);
    const { pairs, removed, added, memory, tables } = compareModules(x.m, y.m);
    const own = pairs.filter((p) => !x.m.functions[p.from].import);
    const count = (state) => own.filter((p) => p.state === state).length;
    const RANK = ['changed', 'unclear', 'moved'];
    const differ = own
      .filter((p) => p.state !== 'same')
      .sort((p, q) => RANK.indexOf(p.state) - RANK.indexOf(q.state) || p.alike - q.alike);
    const about = (z, n) => ({ function: n, size: z.m.functions[n].end - z.m.functions[n].at, data: fromPage('script', { name: z.nameOf(n) }) }); // prettier-ignore
    const isOwn = (z) => (n) => !z.m.functions[n].import;
    const numbered = (kind, z, n) => (kind === 'function' ? z.nameOf(n) : `${kind} ${n}`);
    const named = (list) => few(list.map(({ kind, was, now }) => `${numbered(kind, x, was)} -> ${numbered(kind, y, now)}`)); // prettier-ignore
    const rows = differ.map((p) => ({
      function: p.from,
      now: p.to,
      state: p.state,
      alike: Math.floor(p.alike * 100) / 100,
      paired_because: p.how,
      data: fromPage('script', {
        name: x.nameOf(p.from),
        now: y.nameOf(p.to),
        ...(p.numbers.length && { values: few(p.numbers.map(({ was, now }) => `${was} -> ${now}`)) }),
        ...(p.others.length && { outside: named(p.others) }),
        ...(p.open.length && { not_compared: named(p.open) }),
      }),
      ...(p.data.length && { other_data: few(p.data.map(({ was, now, bytes }) => `${hex(was)} -> ${hex(now)}: ${bytes} bytes`)) }), // prettier-ignore
    }));
    const notes = [
      ...(memory.unplaced ? [`${memory.unplaced} pieces of data go to a place that is only known when the module runs, so they were not compared`] : []), // prettier-ignore
      ...(tables.places || !tables.isKnown ? [`What a call through a table reaches: ${tables.others} of ${tables.places} places hold a function that does not belong to the other one${tables.isKnown ? '' : ', and a table can be changed while the module runs'}. This is not part of any state above`] : []), // prettier-ignore
    ];
    return {
      same: count('same'),
      moved: count('moved'),
      unclear: count('unclear'),
      changed: count('changed'),
      means: COMPARED,
      memory: {
        differs: memory.bytes,
        parts: memory.ranges.length,
        ...(memory.ranges.length && {
          other_data: few(memory.ranges.map(([from, to]) => `${hex(from)} to ${hex(to)}`)),
        }),
      },
      ...(notes.length && { notes }),
      ...page(rows, after, limit),
      removed: page(removed.filter(isOwn(x)).map((n) => about(x, n)), after, limit), // prettier-ignore
      added: page(added.filter(isOwn(y)).map((n) => about(y, n)), after, limit), // prettier-ignore
    };
  },
  async check(x, { function: word, after, limit = Infinity, seconds = SECONDS }) {
    const only = word === undefined ? { from: after, count: limit } : { from: x.find(word), count: 1, inputs: 40 };
    const r = await inThread('check', x.bytes, { ...only, seconds }, seconds * 2 + 10);
    const sum = (key) => r.ways.reduce((n, w) => n + w[key], 0);
    const partly = r.ways.filter((w) => w.reached < w.all).sort((p, q) => q.all - q.reached - (p.all - p.reached));
    return {
      note: 'Each function ran in the engine and as readable code, with the same inputs, memory and answers from outside. It shows that the readable form is right for these inputs, not for all, and nothing about ways that no run came to: bodies of functions and loops, and sides of a question', // prettier-ignore
      functions: r.looked,
      same: r.functions.same,
      wrong: r.functions.wrong,
      not_run: r.functions.notRun,
      not_readable: r.functions.notReadable,
      runs: r.runs,
      ended_in_a_trap: r.stopped,
      cut_off: r.cutOff,
      ways: sum('all'),
      ways_reached: sum('reached'),
      ...(partly.length && { not_all_reached: { total: partly.length, items: partly.slice(0, 20).map((w) => ({ function: w.index, ways: w.all, ways_reached: w.reached, data: fromPage('script', { name: x.nameOf(w.index) }) })) } }), // prettier-ignore
      ...(r.wrong.length && { differences: fromPage('script', { values: few(r.wrong.map((w) => `function ${w.index}(${w.args.join(', ')}): ${w.why}`), 20) }) }), // prettier-ignore
      ...(r.next !== null && { more: `after: ${r.next}` }),
    };
  },
  async run(x, o) {
    if (o.function === undefined) throw new Error('run needs function');
    const call = (text) => {
      const [, word, args] = /^\s*(.+?)\s*\((.*)\)\s*$/s.exec(text) ?? [];
      if (!word) throw new Error(`"${text}" is not a call such as malloc(16)`);
      return { index: x.find(word), args: args.split(',').map((a) => a.trim()).filter(Boolean) }; // prettier-ignore
    };
    const calls = [...(o.first ?? []).map(call), { index: x.find(o.function), args: o.arguments ?? [] }];
    const answers = Object.fromEntries((o.answers ?? []).map((text) => [cutAt(text)[0], cutAt(text)[1].split(',').map((v) => v.trim())])); // prettier-ignore
    const writes = (o.memory ?? []).map(writeOf);
    const options = { calls, answers, writes, isStarted: !!o.start, pages: o.pages, steps: o.steps };
    const r = await inThread('run', x.bytes, options, o.seconds ?? SECONDS);
    const where = (s) => ({ function: s.function, ...(s.at !== null && { at: hex(s.at) }) });
    const ended = {
      ...('value' in r && { result: r.value === undefined ? 'nothing' : resultText(x, calls.at(-1).index, r.value) }),
      ...(r.trap && { trap: r.trap }),
      ...(r.cut && { cut: r.cut === 'steps' ? `after ${o.steps ?? LIMITS.steps} steps (calls and rounds of loops)` : 'it calls itself too deep' }), // prettier-ignore
      ...(r.stack?.length && { stack: r.stack.slice(0, 20).map(where) }),
    };
    if (r.failedBefore) return { experiment: EXPERIMENT, failed: r.failedBefore === 'start' ? 'the start function did not end well' : `call ${r.failedBefore} before it did not end well`, ...ended }; // prettier-ignore
    const changes = r.memory.flatMap((k) => k.changes.map((c) => ({ ...c, memory: k.index })));
    const moreChanges = r.memory.reduce((sum, k) => sum + k.more, 0);
    const outside = page(r.outside.map((c) => ({ function: c.function, data: fromPage('value', { arguments: c.args.map(valueText), gives: valueText(c.gives) }) })), o.after, o.limit ?? ROWS); // prettier-ignore
    const globals = r.globals.map((g) => ({ global: g.index, was: valueText(g.before), now: valueText(g.after) }));
    return {
      experiment: EXPERIMENT,
      ...ended,
      steps: r.steps,
      outside_calls: { ...outside, ...(r.moreCalls && { left_out: r.moreCalls }) },
      memory_changes: page(changes.map(changeRow), o.after, o.limit ?? ROWS),
      ...(moreChanges && { changed_bytes_left_out: moreChanges }),
      global_changes: page(globals, o.after, o.limit ?? ROWS),
    };
  },
};
const cutAt = (text) => {
  const n = text.indexOf('=');
  if (n < 1) throw new Error(`"${text}" needs a = in it`);
  return [text.slice(0, n), text.slice(n + 1)];
};
// ADDRESS=text:hello, ADDRESS=hex:00ff. The address can be $1, what the first call before gave.
function writeOf(text) {
  const [at, what] = cutAt(text);
  if (what.startsWith('text:')) return { at, bytes: Buffer.from(what.slice(5)) };
  const digits = /^hex:((?:[\da-f]{2})*)$/i.exec(what)?.[1];
  if (digits === undefined) throw new Error(`"${what}" is neither text:... nor hex:... with two digits for each byte`);
  return { at, bytes: Buffer.from(digits, 'hex') };
}
function resultText(x, index, value) {
  const [type] = x.m.functions[index].results;
  const isSigned = typeof value === 'number' ? value < 0 && type === 'i32' : value < 0n;
  const same = typeof value === 'bigint' ? BigInt.asUintN(64, value) : value >>> 0;
  return valueText(value) + (typeof value !== 'object' && isSigned ? ` (0x${same.toString(16)})` : '');
}
function changeRow({ memory, from, end, before, after }) {
  const [was, now] = [before, after].map((b) => Buffer.from(b).subarray(0, BYTES));
  return {
    ...(memory && { memory }),
    address: from,
    length: end - from,
    was: was.toString('hex'),
    now: now.toString('hex'),
    data: fromPage('value', { text: printed(now) }),
  };
}

export function wasmVerbs(store, { str, int, resolve = (name) => ({ store, name }) }) {
  const kept = new Map();
  const bytesOf = (name) => {
    if (/\.wasm$/i.test(name) && fs.existsSync(name)) return fs.readFileSync(name);
    const at = resolve(name);
    const [, instance, script] = /^(\d+):(\d+)$/.exec(at.name) ?? [];
    if (!script) throw new Error('Give RECORDING:SCRIPT, such as 12:3 or live:3, or the path of a module (.wasm)');
    const [row] = at.store.all('SELECT hash FROM scripts WHERE id=? AND instance=?', script, instance);
    if (!row) throw new Error(`Session ${instance} has no script ${script}`);
    return at.store.get(row.hash);
  };
  const open = (name) => {
    const bytes = bytesOf(name);
    const last = kept.get(name);
    if (last?.bytes.equals(bytes)) return last;
    if (!isWasm(bytes)) throw new Error(`${name} is not a WebAssembly module; scripts lists which are`);
    kept.delete(name);
    if (kept.size > 1) kept.delete(kept.keys().next().value);
    kept.set(name, new Module(bytes));
    return kept.get(name);
  };
  const texts = (description) => ({ type: 'array', items: { type: 'string' }, description });
  return {
    wasm: {
      about:
        'A WebAssembly module taken apart. summary: imports, exports, known hashes and ciphers (a changed constant is named), tables, libraries. functions: all of them, with who calls them. code: one function as JavaScript that runs, each line with its byte in the module, or the whole module. graph: the blocks of one function. calls: who calls whom, also through tables. compare: which functions are the same, changed or new in another build (against). check: runs functions in the engine and as readable code and compares. run: one function alone with chosen arguments, memory and answers from outside, marked as an experiment.',
      args: ['module', 'show', 'function'],
      need: ['module'],
      props: {
        module: str('RECORDING:SCRIPT, such as 12:3 or live:3, or the path of a module (.wasm)'),
        show: { type: 'string', enum: PARTS, description: 'Default summary' },
        function: str('A function by its number or name'),
        against: str('For compare: the newer module, named like module'),
        arguments: texts(
          'For run: one text for each argument, such as 12, -1, 0xff, 1.5; $1 is what the first call in first gave',
        ),
        memory: texts('For run: bytes put into memory before, as ADDRESS=text:hello or ADDRESS=hex:00ff'),
        first: texts('For run: calls that run before on the same memory, such as malloc(16)'),
        answers: texts('For run: what an import gives each time, such as env.now=5'),
        start: { type: 'boolean', description: 'For run: let the start function of the module run first' },
        steps: int(`For run: calls and rounds of loops until it is stopped, default ${LIMITS.steps}`, 1, 2_000_000_000),
        pages: int(`For run: pages of 64 KB a memory may have, default ${LIMITS.pages}`, 1, 16384),
        seconds: int(`For run and check: the most time, default ${SECONDS}`, 1, 600),
        after: int('Leave out this many rows or lines, to read on. For check the function to begin with', 0),
        limit: int(`Most rows, default ${ROWS}, or lines of code, default ${LINES}`, 1, 100000),
      },
      async run({ module, show = 'summary', after = 0, ...o }) {
        return SHOWS[show](open(module), { after, ...o }, open);
      },
    },
  };
}
