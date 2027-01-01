// What the core reads in the text of a script beside its bytecodes: what literals hold, which long texts there are and
// what functions write that never ran. In Rust beside src/literal-contents.js, src/long-texts.js and src/other-ways.js,
// on real recordings of V8. C1_COUNT=<n> makes so many random scripts, C1_SEED=<n> others, C1_SHOW=<n> prints so many
// that differ.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Script } from 'node:vm';
import { Writer, writeCode } from '../src/core.js';
import { Inner, literalContents } from '../src/literal-contents.js';
import { bothLongTexts } from '../src/long-texts.js';
import { neverRan } from '../src/other-ways.js';
import { codesOf } from '../src/shadow.js';
import { traceOf } from '../src/step-traces.js';
import { programOf, skip as noCore } from './built-core.js';
import { skip as noHook } from './hook.js';
import { randomLiterals, randomWrites } from './random-literals.js';

const skip = noHook || noCore;
const COUNT = Number(process.env.C1_COUNT ?? 120);
const SEED = Number(process.env.C1_SEED ?? 1);
const SHOW = Number(process.env.C1_SHOW ?? 3);

const sourcesOf = (records) =>
  records
    .filter(({ kind, fields }) => kind === 'ScriptCompiled' && typeof fields.source === 'string')
    .map(({ fields }) => [fields.script ?? null, fields.source]);
const plain = (v) => {
  if (v === undefined) return 'undefined';
  return typeof v === 'number' ? [Object.is(v, -0) ? '-0' : String(v)] : v;
};
const entry = ([key, v, after]) => [
  plain(key),
  v instanceof Inner ? { list: v.isList, has: v.entries.map(entry) } : plain(v),
  after === undefined ? 0 : plain(after),
];
/** What the JavaScript reads, in the form of c1-compare in-source */
function inJavaScript(records) {
  const codes = codesOf(records);
  const literals = [...codes.values()].flatMap((code) => {
    const source = sourcesOf(records).find(([number]) => number === null || number === code.script)?.[1];
    const found = source ? literalContents(code, source.slice(code.start, code.end)) : new Map();
    const sizes = (all) =>
      [...all].map(([size, { text, own }]) => [size, text === null ? null : { list: true, has: own.map(entry) }]);
    return [...found].sort(([a], [b]) => a - b).map(([offset, all]) => [code.number, offset, sizes(all)]);
  });
  const { constants, inSource } = bothLongTexts(records);
  const { fields, globals, within } = neverRan(records, codes);
  const names = (all) => [...all].sort();
  return {
    ...{ literals, constants: names(constants), inSource: names(inSource) },
    ...{ fields: names(fields), globals: names(globals), within: [...within].sort((a, b) => a - b) },
  };
}
/** The same of several recordings in Rust */
function inRust(all) {
  const folder = mkdtempSync(path.join(tmpdir(), 'c1-in-source-'));
  try {
    const lines = all.map((records, n) => {
      const to = new Writer();
      writeCode(to, records);
      writeFileSync(path.join(folder, `code${n}`), to.all());
      return JSON.stringify({ code: path.join(folder, `code${n}`), sources: sourcesOf(records) });
    });
    writeFileSync(path.join(folder, 'lines'), lines.join('\n'));
    const out = execFileSync(programOf('c1-compare'), ['in-source', path.join(folder, 'lines')], {
      encoding: 'utf8',
      maxBuffer: 1 << 29,
    });
    return out.trim().split('\n').map(JSON.parse); // prettier-ignore
  } finally {
    rmSync(folder, { recursive: true });
  }
}
async function tracesOf(script) {
  try {
    return await traceOf(script);
  } catch (error) {
    if (!/Error/.test(error.message)) throw error; // One that is refused or ends with an error says less, no more
    return [];
  }
}
const isSame = (a, b) => JSON.stringify(a) === JSON.stringify(b);
/**
 * Whether Rust says at least what the JavaScript says of literals. It also knows those in generators, in the fields of
 * classes and in code of `eval`, which the JavaScript reads as something else.
 */
function hasThose(mine, said) {
  const known = new Map(said.map(([number, offset, sizes]) => [`${number}:${offset}`, sizes]));
  return mine.every(([number, offset, sizes]) => !sizes.length || isSame(sizes, known.get(`${number}:${offset}`)));
}
/** Compares them and gives how much there was of each. */
async function compare(t, scripts) {
  const all = [];
  for (const [name, script] of scripts) for (const records of await tracesOf(script)) all.push([name, script, records]);
  const said = inRust(all.map(([, , records]) => records));
  const seen = { literals: 0, known: 0, constants: 0, inSource: 0, fields: 0, globals: 0, within: 0 };
  let shown = 0;
  const wrong = [];
  all.forEach(([name, script, records], n) => {
    const mine = inJavaScript(records);
    for (const key of Object.keys(mine)) {
      seen[key] += mine[key].length;
      if ((key === 'literals' ? hasThose : isSame)(mine[key], said[n][key])) continue;
      wrong.push(`${name}: ${key}`);
      if (shown++ < SHOW)
        t.diagnostic(`${name} ${key}\n${script}\nJS ${JSON.stringify(mine[key])}\nRS ${JSON.stringify(said[n][key])}`);
    }
    seen.known += mine.literals.filter(([, , sizes]) => sizes.some(([, own]) => own)).length;
  });
  assert.deepEqual(wrong, []);
  return seen;
}
const randomFrom = (seed) => {
  let state = seed;
  return (n) => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return Math.floor((state / 2 ** 32) * n);
  };
};
const isScript = (text) => {
  try {
    return Boolean(new Script(text));
  } catch {
    return false;
  }
};
const seeds = Array.from({ length: COUNT }, (_, n) => SEED + n);

test('what random literals hold', { skip, timeout: 900_000 }, async (t) => {
  const seen = await compare(t, seeds.map((seed) => [`literals ${seed}`, randomLiterals(randomFrom(seed * 7919))])); // prettier-ignore
  t.diagnostic(JSON.stringify(seen));
  assert.ok(seen.known > COUNT && seen.known < seen.literals, 'some are sure and others are not');
});
test('what random functions write that never ran', { skip, timeout: 900_000 }, async (t) => {
  const all = seeds.map((seed) => [`writes ${seed}`, randomWrites(randomFrom(seed * 104729))]);
  const scripts = all.filter(([, text]) => isScript(text));
  const seen = await compare(t, scripts);
  t.diagnostic(JSON.stringify({ scripts: scripts.length, ...seen }));
  assert.ok(scripts.length > COUNT / 2, 'most are scripts');
  for (const what of ['fields', 'globals', 'within']) assert.ok(seen[what] > COUNT / 5, `too few ${what}`);
});

const LONG = 'ab\\x41\\u0042\\u{1F600}\\n\\101\\0\\q\\\'\\"'.repeat(150);
const WRITES = {
  'functions that never ran': `var total = 0, other = 1; const box = { a: 1 };
    function never() { total++; box.b = 2; delete box.c; [box.d, box['e f']] = [1, 2]; for (box.g of []); for (box.h in {}); box[1] += 1; box[x] = 1; box.i.j = 3; }
    function outer() { let inside = 1, alone = 2; function silent() { inside = 2; box.k++; } if (inside > 5) silent(); alone = 3; return inside; }
    outer(); Object.assign(box, { l: 1, 'm n': 2, [other]: 3, ...box, o() {} }, { p: 1 }); Object.assign({ q: 1 }, { r: 1 });
    Object.defineProperty(box, 's', { value: 1 }); Object.defineProperty(box, 7, { value: 1 }); (() => total)();`,
  'arrows in arrows': `var x = 0; const f = (a) => (b) => (c) => { x = a; }; const g = f(1); g(2); const h = (a) => (b) => [a, 1, 2]; h(1)(2);`,
  'functions of all kinds': `class A { a = [1, 2]; static b = { c: 1 }; static { this.d = [3, 4]; } m() { return [5, this]; } get e() { return { f: 2, g: this }; }
      async h() { return [6, await 1]; } *i() { yield [7, 1]; } async *j() { yield { k: 1 }; } ['l' + 1]() { return [8, 2]; } }
    const o = new A(); o.m(); o.e; o.h(); [...o.i()]; o.j().next(); o.l1(); (async (a) => [a, 9])(1); (async a => [a, 10])(1); (async function () { return [11, this]; })();
    new Function('a', 'return [a, 12, 13]')(1); eval('[14, 15, { z: 1 }]'); [1, 2].map((v) => [v, { w: 16 }]);`,
  'the order of V8': `let i, a, b, c; for (i = [1].length; [2, 3].length > i; [4, 5, 6].length) { i++; [7]; }
    switch ([8, i].length) { case [9].length: [10, i]; break; case [11, 12].length: [13, i, i]; }
    [a = [14, i]] = [[15, i][5]]; ({ a = [16], b = { c: 17, d: i } } = { a: undefined }); var { e = [18, i] } = { f: [19, i, i] };
    for (const g of [20, i, 21]) [22, g]; for (const h in [23, i, i, i]) [24, h]; Math.max(25, ...[26, i], 27); [...[28, i], 29]; [30, ...[31, i], 32, i];`,
  'long texts in quotes': `const a = { code: "${LONG}" }; const b = '${LONG}x'; const c = \`${'line\n'.repeat(300)}\`;
    const d = \`\${a}${'y'.repeat(1500)}\${'}'}${'z'.repeat(1200)}\`; const e = "${'w\\\n'.repeat(900)}"; a.code; b; c; d; e;`,
};
test('functions, writes and long texts by hand', { skip }, async (t) => {
  const seen = await compare(t, Object.entries(WRITES));
  t.diagnostic(JSON.stringify(seen));
  for (const [what, count] of Object.entries(seen)) assert.ok(count, `no ${what}`);
});

const FIELDS = `class A { a = [1, 2]; static b = { c: 1 }; static { this.d = [3, 4]; } m() { return [5, this]; } }
  class B extends A { x; ['q' + 1] = [1, 2, this]; y = { a: 1 }; z() {} static s = [5, 6]; static t = [7, this]; }
  const C = class { #p = [1, 2, 3]; static #q = [4, this] }; new B(); new C();
  function* g() { yield [8, 9, this]; } [...g()]; eval('[14, 15]'); eval('[1, 2].map((v) => [v, 16])');`;
test('what the fields of classes and generators hold', { skip }, async () => {
  const all = await tracesOf(FIELDS);
  const entries = inRust(all).flatMap(({ literals }) =>
    literals.flatMap(([, , sizes]) => sizes.map(([, own]) => own.has.map(([key, v]) => `${key}: ${v}`).join(', '))),
  );
  assert.deepEqual(entries.sort(), [
    ...['0: 1, 1: 2', '0: 1, 1: 2', '0: 1, 1: 2, 2: 3', '0: 3, 1: 4', '0: 4', '0: 5, 1: 6', '0: 7', '0: 8, 1: 9'],
    ...['a: 1', 'c: 1'],
  ]);
});
