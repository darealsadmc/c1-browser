// Functions that are the same in Rust, compared with src/same-code.js: in two recordings, and in one that made them
// from a text more than once. `C1_SEED` and `C1_COUNT` choose other random functions.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomFrom } from '../src/chosen-inputs.js';
import { Writer, writeCode } from '../src/core.js';
import { contentOf, joinCopies, numberLike, pairCodes, workOf } from '../src/same-code.js';
import { codesOf } from '../src/shadow.js';
import { traceOf } from '../src/step-traces.js';
import { answersOf, skip as noCore } from './built-core.js';
import { skip as noHook } from './hook.js';

const [SEED, COUNT] = [Number(process.env.C1_SEED ?? 1), Number(process.env.C1_COUNT ?? 600)];
const NAMES = ['Ldar', 'LdaZero', 'Add', 'Mov', 'LdaConstant', 'Return'];
// As the engine writes them into a trace. What JSON has no number for is a text there.
const LARGE = [{ bigint: '7' }, { bigint: '-7' }, { bigint: '18446744073709551615' }];
const CONSTANTS = [
  0,
  0.5,
  7,
  '7',
  'text',
  '',
  null,
  ...['NaN', 'Infinity', '-Infinity', '-0'].map((number) => ({ number })),
];
CONSTANTS.push(...LARGE);

/** The records of two recordings of nearly the same functions */
function recordingsFrom(seed) {
  const next = randomFrom(seed);
  const below = (n) => next() % n;
  const any = (all) => all[below(all.length)];
  const bytecode = () => {
    const operands = Array.from({ length: below(3) }, () =>
      any(['r0', 'r1', 'r12', 'a0', '<this>', 0, 1, -1, 2 ** 32 - 1]),
    );
    return [any(NAMES), ...operands];
  };
  const templateOf = (depth) => ({
    params: 1 + below(2),
    body: Array.from({ length: any([1, 1, 1, 2, 2, 3, 28, 29, 30]) }, bytecode),
    constants: Array.from({ length: below(3) }, () => any(CONSTANTS)),
    inner: Array.from({ length: depth < 2 ? below(3) : 0 }, () => templateOf(depth + 1)),
    isLoop: !below(8),
  });
  const templates = Array.from({ length: 1 + below(4) }, () => templateOf(0));
  // The same function with one thing changed
  const nearly = (one) => {
    const [body, constants, inner] = [[...one.body], [...one.constants], [...one.inner]];
    const changed = { ...one, body, constants, inner };
    any([
      () => (body[below(body.length)] = bytecode()),
      () => constants.length && (constants[below(constants.length)] = any(CONSTANTS)),
      () => constants.push(any(CONSTANTS)),
      () => (changed.params = 3 - one.params),
      () => (changed.isLoop = !one.isLoop),
      () => inner.length && (inner[0] = nearly(inner[0])),
      () => body.push(bytecode()),
    ])();
    return changed;
  };
  const recording = (scripts) => {
    const all = [];
    const write = (one, script, start) => {
      let end = start + 5 + below(3); // Its name can have another length
      const constants = one.constants.map((c) => c);
      for (const inner of one.inner) {
        // `(x) => x` begins where its script does.
        const at = below(6) ? end : start;
        constants.push({ function: at });
        end = Math.max(end, write(inner, script, at)) + 1;
      }
      const code = one.body.map((i, n) => [n * 2, ...i]);
      if (one.isLoop) code.push([code.length * 2, 'JumpLoop', 0, 0, below(2) * 2]);
      const value = JSON.stringify({ params: one.params, length: code.length * 2, code, constants });
      if (below(12)) all.push({ script, function: start, end, value }); // Else it never ran
      return end;
    };
    for (const [script, those] of scripts) {
      let at = below(4);
      for (const one of those) at = write(one, script, at) + below(2);
    }
    if (!below(3)) all.sort(() => below(3) - 1);
    // V8 has numbers for other things as well.
    return all.map((fields, n) => ({
      kind: 'FunctionCode',
      fields: { ...fields, name: '', object: 3 + n * 2 + below(2) },
    }));
  };
  const some = () => any(templates);
  const scripts = Array.from({ length: 1 + below(5) }, (_, n) => {
    const those = Array.from({ length: 1 + below(4) }, () => (below(4) ? some() : nearly(some())));
    return [n + 1, those];
  });
  const others = scripts.map(([script, those]) => {
    const now = those.map((one) => (below(5) ? one : nearly(one))).filter(() => below(9));
    return [script, below(6) ? now : now.reverse()];
  });
  return [recording(scripts), recording(others)];
}

const tablesOf = (records) => {
  const to = new Writer();
  writeCode(to, records);
  return [...to.all()];
};
const lineOf = ([records, known], but) => ({ code: tablesOf(records), known: tablesOf(known), but });
// For each the first one that is equal
const firstOf = (all) => all.map((one) => all.indexOf(one));
const numbersOf = (codes) => [...codes.values()].map((code) => code.number);
function fromJavaScript([records, others], but) {
  const [codes, known] = [codesOf(records), codesOf(others)];
  const [mine, theirs] = [[...codes.values()], [...known.values()]];
  const find = (script, at) => mine.findLast((code) => code.script === script && code.start === at);
  const same = [firstOf(mine.map(contentOf)), firstOf(mine.map((code) => workOf(code, find)))];
  const pairs = pairCodes(mine, theirs);
  joinCopies(known, but);
  numberLike(codes, known);
  const like = numbersOf(codes);
  joinCopies(codes, but);
  const found = mine.map((code) => (pairs.has(code) ? theirs.indexOf(pairs.get(code)) : null));
  return [...same, found, numbersOf(known), like, numbersOf(codes)];
}

const WHAT = ['contents', 'work', 'pairs', 'numbers of the known ones', 'numbers like those', 'numbers of all'];
test('functions are the same in Rust', { skip: noCore }, (t) => {
  const all = Array.from({ length: COUNT }, (_, n) => recordingsFrom(SEED + n));
  const buts = all.map(([records], n) => records[n % (records.length + 1)]?.fields.object ?? null);
  const says = answersOf('same-code', all.map((both, n) => lineOf(both, buts[n]))); // prettier-ignore
  let [joined, paired, alone] = [0, 0, 0];
  for (const [n, both] of all.entries()) {
    const mine = fromJavaScript(both, buts[n]);
    for (const [k, list] of mine.entries()) assert.deepEqual(says[n][k], list, `functions ${SEED + n}, ${WHAT[k]}`);
    if (new Set(mine[5]).size < mine[5].length) joined++;
    paired += mine[2].filter((one) => one !== null).length;
    alone += mine[2].filter((one) => one === null).length;
  }
  t.diagnostic(`${COUNT} pairs of recordings, ${joined} with copies, ${paired} functions found again and ${alone} not`);
  assert.ok(joined > COUNT / 3 && paired > COUNT && alone > COUNT / 3);
});

// Handlers that are made anew before each use, under names of several lengths
const remaking = (input) => `(function (x) {
  const T = ['h = h * 31 + x | 0;', 'h ^= 5n < h ? 1 : 2;', 'h = [h, 1].map((v) => v + h)[0];', 'h = h > 1 / 0 ? 1 : h + 1;',
    'h = h > -1 / 0 ? h + 1 : 1;', 'for (let i = 0; i < 2; i++) h += i;'];
  let h = 7;
  for (let n = 0; n < 30; n++) h = eval('(function (h, x) { const ' + 'abcde'.slice(n % 5) + ' = x; ' + T[n % T.length] + ' return h; })')(h, x);
  return h;
})(${input})`;
test('functions of scripts are the same in Rust', { skip: noCore || noHook }, async () => {
  const [[first], [second]] = [await traceOf(remaking('5')), await traceOf(remaking('"a longer input"'))];
  const mine = fromJavaScript([first, second], null);
  assert.deepEqual(answersOf('same-code', [lineOf([first, second], null)]), [mine]);
  assert.ok(new Set(mine[5]).size < mine[5].length);
});
