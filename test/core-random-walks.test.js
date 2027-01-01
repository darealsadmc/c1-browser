// The walk of the core on random programs, see walk-programs.js: what stays known behind a cut or is set aside, and
// what lies in a list that is handed over as a whole.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Shadow, stepsOf } from '../src/shadow.js';
import { traceOf } from '../src/step-traces.js';
import { skip as noCore } from './built-core.js';
import { FOR_PROGRAMS, Kept, walked, WAYS } from './core-walk.js';
import { skip as noHook } from './hook.js';
import { skip as noBigInts } from './with-big-ints.js';
import { bigIntsOf, endedOf, keepsOf, manyPlacesOf, middlesOf } from './walk-programs.js';

const skip = noCore || noHook;
const COUNT = 24;
const all = { ...WAYS, ...FOR_PROGRAMS };
const KEPT = ['with some formulas kept', 'with some formulas of parts kept'];

/** Walks through each of these programs in these ways */
function walkAll(name, programs, ways) {
  const kept = new Kept(name);
  for (const [source, records] of programs)
    for (const way of ways) {
      const { fault, odd } = kept.add(`${way}: ${source}`, walked(records, all[way]));
      assert.deepEqual([fault, odd], [null, 0], `${way}: ${source}`);
    }
  kept.compare();
}
const programs = (count, programOf) =>
  Promise.all(Array.from({ length: count }, async (_, n) => [programOf(n + 1), (await traceOf(programOf(n + 1)))[0]]));
/** How many places were written, and how often something was a BigInt: whether a program is what it was written for */
function countsOf(records) {
  const places = new Set();
  let big = 0;
  const saw = ({ v }) => (big += typeof v === 'bigint');
  const eyes = { write: (cell, node) => (places.add(cell), saw(node)), put: (_, __, node) => saw(node) };
  new Shadow(records, eyes).run(stepsOf(records));
  return { places: places.size, big };
}

test('what stays known behind a cut, and what a list holds', { skip }, async () => {
  walkAll('kept', await programs(COUNT, keepsOf), KEPT);
});
test('more places than a walk keeps the formulas of', { skip }, async () => {
  const all = await programs(1, manyPlacesOf);
  assert.ok(countsOf(all[0][1]).places > 50_000);
  walkAll('places', all, KEPT.slice(0, 1));
});
test('as many entries as are told of all lists together', { skip }, async () => {
  const source = `const all = []; let s = 0; for (let i = 0; i < 4994; i++) all[i] = i;
    for (let i = 0; i < 24; i++) { s += [[i], all].indexOf(0); if (i % 3 === 2) all.push(i); else if (i % 3) s++; } s;`;
  walkAll('entries', await programs(1, () => source), KEPT);
});
test('calculations with BigInts', { skip: skip || noBigInts }, async () => {
  const all = await programs(COUNT, bigIntsOf);
  for (const [source, records] of all) assert.ok(countsOf(records).big > 9, `hardly a BigInt: ${source}`);
  walkAll('big', all, ['as one piece', 'cut anywhere', 'as for a program', KEPT[0]]);
});
test('what nobody knows of a run that goes on answers no question', { skip }, async () => {
  // Three runs wait at once, and nothing in the trace tells which of them goes on.
  const waits = (body) =>
    `async function w(x) { let i = x, n = 0; ${body} return x; } for (let k = 0; k < 3; k++) w(k);`;
  const questions = [
    'i === 0',
    'n === 0',
    '!n',
    'i == null',
    'n !== undefined',
    'typeof i === "number"',
    'i % 2 === 1',
  ];
  for (const question of questions)
    for (const body of [`await x; if (${question}) x = 5;`, `await x; const is = ${question}; if (is) x = 5;`]) {
      const [records] = await traceOf(waits(body));
      for (const [way, how] of Object.entries(all)) assert.equal(walked(records, how).odd, 0, `${way}: ${body}`);
    }
});
test('a generator that goes on in a function that is left out', { skip }, async () => {
  // d() gives texts of a table, so a second walk leaves its calls out. `does`: what else it does
  const program = (
    does,
  ) => `function* g() { for (;;) for (let i = 0; i < 5; i++) yield i % 3 === 0 ? 'a' : i % 3 === 1 ? 'b' : 'c'; }
    function* own() { yield 1; yield 2; }
    const a = g(), t = ['ab', 'cd', 'ef', 'gh', 'ij', 'kl', 'mn', 'op', 'qr', 'st'];
    function d(n) { ${does} let o = ''; for (let j = 0; j < t[n].length; j++) o += String.fromCharCode(t[n].charCodeAt(j) ^ 1); return o; }
    function p() { return d(0) + d(1) + d(2); } function q() { return d(3) + d(4) + d(5); } function r() { return d(6) + d(7) + d(8); }
    let s = ''; for (let k = 0; k < 60; k++) { s = p() + q() + r(); for (let m = 0; m < 8; m++) s += a.next().value; for (let z = 0; z < 20; z++) s = s.slice(1); } s;`;
  const leftOut = { '': true, 'for (const one of own()) n += one - one;': true, 'a.next();': false };
  for (const [does, isLeftOut] of Object.entries(leftOut)) {
    const [records] = await traceOf(program(does));
    for (const [way, how] of Object.entries(all)) assert.equal(walked(records, how).odd, 0, `${way}: ${does}`);
    assert.equal(walked(records, all['as for a program']).skipped > 0, isLeftOut, does);
  }
});
test('functions that wait, or ended between those that run', { skip }, async () => {
  const all = [...(await programs(COUNT, middlesOf)), ...(await programs(COUNT, endedOf))];
  walkAll('waiting', all, ['as one piece', 'cut anywhere', 'as for parts of a program']);
});
