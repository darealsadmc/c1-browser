// The calculations behind what a script handed out: core/src/taint/history.rs and slice.rs beside `History` and `Slice`
// of src/source-slice.js, which answer where there is no core.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compile } from '../bench/compile.js';
import { programs } from '../bench/programs.js';
import { Ref } from '../src/shadow.js';
import { bytesOf, sliceInCore, sliceOf } from '../src/source-slice.js';
import { followInJavaScript, threadsOf } from '../src/taint.js';
import { isSameInBoth } from './core-follow.js';
import { skip as noCore } from './built-core.js';
import { run, skip as noHook } from './hook.js';
import { programOf } from './taint-programs.js';

const skip = noHook || noCore;
const SEED = Number(process.env.C1_SEED ?? 1);
const COUNT = Number(process.env.C1_COUNT ?? 20);
const AT_ONCE = 5; // Programs in one trace
const PICKED = 6; // Texts of one trace that are looked for

const traced = async (source) => (await run(source, true, undefined, ['--steps'])).recording.records;
function withoutCore(work) {
  const { C1_CORE } = process.env;
  process.env.C1_CORE = '';
  // isFixed() there takes the sources of a value for a node that it was made of, and ends with an error without this.
  Object.defineProperty(Map.prototype, 'args', { value: [], configurable: true });
  try {
    return work();
  } finally {
    delete Map.prototype.args;
    process.env.C1_CORE = C1_CORE;
  }
}

const shown = (v) => {
  const bytes = bytesOf(v);
  if (bytes) return `bytes ${bytes}`;
  if (v instanceof Ref) return `${v.what} ${v.id}`;
  if (typeof v === 'object' && v) return `${Object.prototype.toString.call(v)} ${Object.entries(v).map(([k, one]) => `${k}:${shown(one)}`)}`; // prettier-ignore
  return `${typeof v} ${Object.is(v, -0) ? '-0' : String(v)}`;
};
// All of a slice, where lines name each other by their places. The order of the sources of one value says nothing.
function told(slice) {
  if (!slice) return slice;
  const places = new Map([...slice.lines.map((l, n) => [l, `line ${n}`]), ...slice.inputs.map((l, n) => [l, `input ${n}`])]); // prettier-ignore
  const memories = new Map();
  const memoryOf = (m) => m && memories.set(m, memories.get(m) ?? memories.size).get(m);
  const argument = (a) => ('c' in a ? shown(a.c) : (places.get(a.s) ?? 'elsewhere'));
  const line = ({ args, v, first, changes, memory, from, ...rest }) => ({
    ...JSON.parse(JSON.stringify(rest)),
    from: from?.toSorted(),
    args: args.map(argument),
    v: shown(v),
    first: first && Object.entries(first).map(([key, one]) => [key, shown(one)]),
    changes: changes && [...changes].map(([key, one]) => [key, argument(one)]),
    memory: memoryOf(memory),
  });
  const { lines, inputs, result, limits, decisions, pieces, bytes, lost, ...rest } = slice;
  return {
    ...rest,
    lost: lost.toSorted(),
    lines: lines.map(line),
    inputs: inputs.map(line),
    result: argument(result),
    limits: limits.map(({ op, all, line: own }) => ({
      op,
      own: line(own),
      all: all.map(({ time, count, answer, decision }) => [time, count, answer, decisions.indexOf(decision)]),
    })),
    decisions: decisions.map(({ node: _, made_of: all, answer, ...one }) => ({
      ...one,
      // The JavaScript guesses the way of a jump that asks for something unknown. The core reads it from the trace.
      answer: all.some((of) => of.startsWith('unknown: ')) ? undefined : answer,
      made_of: all.toSorted(),
    })),
    pieces: pieces?.map(({ text, from }) => [text, [...from].sort()]),
    bytes: bytes && [...bytes],
  };
}
let [compared, lines] = [0, 0];
function compare(records, is, options, about) {
  const [thread] = threadsOf(records);
  const rust = told(sliceInCore([...records], thread, is, options));
  assert.notEqual(rust, undefined, 'the core gave no answer');
  const js = told(withoutCore(() => sliceOf([...records], is, options)));
  if (js) for (const of of ['thread', 'size']) delete js[of];
  compared++;
  lines += js?.lines.length ?? 0;
  assert.deepEqual(rust, js, about);
}

const SENDS = [
  `JSON.stringify({ a, b: { c: a[0], d: [a[1], 1] }, e: 'x' })`,
  `btoa(JSON.stringify({ a: a.map(String), n: a.length }))`,
  `a.map((v) => 'v=' + encodeURIComponent(String(v))).join('&')`,
  `(() => {
    const t = new TextEncoderLike(String(a[0]) + a[1]);
    const view = new DataView(t.b.buffer);
    view.setUint16(2, t.b[0] * 3);
    const list = [...t.b.subarray(1)];
    const [first] = list;
    list.shift(); // What it gives is not used: src/source-slice.js would do it twice.
    list.push(first, view.getUint8(3));
    return list.reverse().join();
  })()`,
  `(() => { let h = 7; for (const c of String(a[1])) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0; return h.toString(16); })()`,
  `(() => {
    const table = new Uint32Array(16);
    const t = String(a[0]);
    for (let i = 0; i < t.length; i++) table[t.charCodeAt(i) & 15] += i;
    return Array.from(table, (x, i) => x * i).reduce((p, q) => p + q);
  })()`,
  `(() => {
    const all = String(a[0]).split('');
    const at = { n: 0, list: [] };
    while (at.n < all.length) { const c = all[at.n++]; if (c > '5') at.list.unshift(c); else at.list[at.list.length] = c; }
    return at.list.concat(all.slice(2, 4)).join('') + all.indexOf('9');
  })()`,
  `(() => {
    const t = String(a[1]).split('').map((c) => c.charCodeAt(0));
    const all = { max: Math.max(...t), min: Math.min.apply(null, t.filter((c) => c > 40)), at: t.findIndex((c) => c === 48) };
    const [first, ...rest] = t;
    return String.fromCharCode.apply(String, rest.concat(first)) + JSON.stringify({ ...all, own: 'x', list: [1, a[0]] });
  })()`,
  `'plain and constant'`,
];
// The buffer has always the same size, because only Rust says that one hangs on the text.
const sendingAll = (codes) => `
  function TextEncoderLike(t) {
    this.b = new Uint8Array(48);
    for (let i = 0; i < t.length; i++) this.b[i] = t.charCodeAt(i);
  }
  ${codes.map((code, n) => `${/\bawait\b/.test(code) ? 'async ' : ''}function p${n}(out) {\n${code}\n}`).join('\n')}
  const forms = [${SENDS.map((form) => `function send(a) { return ${form}; }`).join(',\n')}];
  (async () => {
    for (const program of [${codes.map((_, n) => `p${n}`)}]) {
      const a = [Math.random()];
      try { await program((value) => { if (a.length < 5) a.push(value); }); } catch {}
      for (const form of forms) { try { Symbol.for(form(a)); } catch {} }
      const b = new TextEncoderLike(String(a[0]) + a[1]).b;
      Object.is({ body: b.buffer }, 0);
      Object.is(b.subarray(2, 9), 0);
    }
  })();`;

test('the calculations of random programs are the same in Rust', { skip, timeout: 280_000 }, async () => {
  for (let from = 0; from < COUNT; from += AT_ONCE) {
    const random = Array.from({ length: 3 * AT_ONCE }, (_, n) =>
      programOf(SEED + 3 * from + n, { inputs: 3, size: 8 }),
    );
    const codes = random.filter(isSameInBoth).slice(0, AT_ONCE);
    const records = await traced(sendingAll(codes));
    const { handed } = followInJavaScript([...records]);
    const texts = [...new Set(handed.map((h) => h.pieces.map((p) => p.text).join('')))];
    for (let n = 0; n < PICKED; n++) {
      const text = texts[(n * 7919 + from) % texts.length];
      compare(records, (v) => v === text, {}, `"${text}" of the programs from ${SEED + from} on`);
    }
    compare(records, (v) => v === 'plain and constant', {}, 'a constant');
    const sent = new Uint8Array(7).fill(1);
    compare(records, (v) => v.length === 7 && typeof v !== 'string', { sent }, 'bytes');
    compare(records, () => false, { sent }, 'as many bytes');
    compare(records, () => false, {}, 'nothing');
  }
  assert.ok(compared >= COUNT * 2 && lines > COUNT * 50, `only ${lines} lines in ${compared} slices`);
});

const argumentsOf = ({ seen }) =>
  typeof seen[0] === 'string' ? ['("hello " + t)'] : seen.map((a) => JSON.stringify(a).replace(/-?\d+/g, (n) => `(t % 1000 + ${n})`)); // prettier-ignore
const plainly = (program) =>
  `${program.code}\nconst t = Date.now(); Symbol.for(String(f(${argumentsOf(program).join(', ')})));`;
function inVm(program, seed) {
  const given = argumentsOf(program);
  let source = compile(program.code, { seed }).source(given.map((_, n) => `@@${n}`));
  given.forEach((text, n) => {
    source = source.replace(`"@@${n}"`, () => text);
  });
  const start = source.lastIndexOf('\nvm(') + 1;
  return `${source.slice(0, start)}const t = Date.now(); Symbol.for(String(${source.slice(start)}));`;
}
test('the calculations of hashes and ciphers are the same in Rust', { skip, timeout: 280_000 }, async () => {
  for (const [name, program] of Object.entries(programs)) {
    for (const source of [plainly(program), inVm(program, SEED + 4)]) {
      const records = await traced(source);
      compare(records, () => true, {}, name);
      // The same text twice: which one it is, is not known for three.
      for (const which of [
        { number: 1, of: 2 },
        { number: 0, of: 3 },
      ])
        compare(records, () => true, { which }, name);
    }
  }
});

// Values that nobody can reach any more are forgotten in between, and what was handed out before that is not.
test('the calculations at both ends of a long trace are the same in Rust', { skip, timeout: 280_000 }, async () => {
  const records = await traced(`
    const list = String(Math.random()).split('');
    const hash = (t, from) => { let h = from; for (let i = 0; i < t.length; i++) h = Math.imul(h ^ t.charCodeAt(i), 16777619); return h; };
    Symbol.for('first=' + hash(list.join('-'), Date.now() | 0));
    const memory = new Uint32Array(16);
    for (let i = 0; i < 150000; i++) memory[i & 15] = (memory[(i + 3) & 15] * 5 + i) >>> 1;
    list.reverse().push(memory[3]);
    Symbol.for('last=' + hash(list.map((c, i) => c + i).join(), 7));`);
  for (const name of ['first=', 'last=']) compare(records, (v) => String(v).startsWith(name), {}, name);
});

test('more calculations than anybody would read are no answer', { skip, timeout: 280_000 }, async () => {
  const records = await traced(`let h = Date.now(); for (let i = 0; i < 70000; i++) h = (h * 31 + i) | 0; Symbol.for('h' + h);`); // prettier-ignore
  const [thread] = threadsOf(records);
  assert.throws(() => sliceInCore(records, thread, () => true), /^Error: More than 200000 calculations made this$/);
});

// A call that changes a list and gives a value as well. src/source-slice.js did it twice: what was read from the list
// afterwards was no calculation then.
const CHANGES = {
  'const a = l.shift(); out(a + l.join(""));': 2,
  'const a = l.push("x"); out(a + l.join(""));': 2,
  'const a = l.splice(1, 2); out(a.join("-") + l.join(""));': 3,
  'const a = l.splice(1, 2); a.push(l.shift()); out(a.join("-") + l.join(""));': 4,
  'const a = l.reverse(); out(a.join("-") + l.join(""));': 3,
  'let s = ""; while (l.length) s += l.shift() + "."; out(s);': 13,
};
test('a call that changes a list is made once', { skip }, async () => {
  for (const [code, least] of Object.entries(CHANGES)) {
    const records = await traced(`const l = String(Date.now()).split(""), out = (t) => Symbol.for(t); ${code}`);
    const { lines, inputs, result, text } = sliceInCore(records, threadsOf(records)[0], () => true);
    assert.deepEqual(inputs.map(({ name }) => name), ['Date.now'], code); // prettier-ignore
    assert.equal(result.s.v, text, code);
    const calls = lines.filter(({ op, name }) => op === 'method' && /^(shift|pop|push|splice|reverse)$/.test(name));
    assert.ok(lines.length >= least && calls.every(({ effect }) => effect), code);
    assert.equal(new Set(calls.map(({ step }) => step)).size, calls.length, code);
  }
});

// Who reads from a list that was moved reads something else with other inputs, and so does all that is made of it.
const MOVED = {
  'const l = [1, 2, 3]; l[0] = 4; l.reverse(); out((l[2] + 1) * 2);': ['list', 'store', 'reverse', '+', '*'],
  'const l = [1, 2, 3]; l[r * 3 | 0] = 9; l[0] = 5; out((l[0] + 1) * 2);': ['*', '|', 'list', 'store', 'store', 'item', '+', '*'], // prettier-ignore
  'const l = [1, 2, 3]; out((l[0] + 1) * 2);': [],
};
test('what comes out of a list that was moved is calculated', { skip }, async () => {
  for (const [code, want] of Object.entries(MOVED)) {
    const records = await traced(`const r = Math.random(), out = (v) => Symbol.for(r + ':' + v); ${code}`);
    const { lines } = sliceInCore(records, threadsOf(records)[0], (v) => String(v).includes(':'));
    const made = lines.map(({ op, name }) => (op === 'method' ? name : op));
    assert.deepEqual(made.toSorted(), [...want, '+', '+'].toSorted(), code);
  }
});
