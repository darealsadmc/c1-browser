// The program of a VM as a script that runs by itself, in Rust and in src/peel.js and src/turns.js. random-lifts.js
// says what can be set.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decompile } from '../src/decompile.js';
import { explain } from '../src/explain.js';
import { peeled } from '../src/peel.js';
import { withoutDefaults } from '../src/program-heading.js';
import { Ref } from '../src/shadow.js';
import { withTurns } from '../src/turns.js';
import { skip as noCore } from './built-core.js';
import { GIVEN, ONLY_IN_RUST } from './given-programs.js';
import { skip } from './hook.js';
import { compareLifts, liftedFrom, saysOf } from './random-lifts.js';
import { RESULTS } from './result-programs.js';
import { fresh, liftOf, valueOf } from './told-lifts.js';

const MOST = 77;
const made = new WeakMap();
const programOf = (lifted) => {
  if (!made.has(lifted)) made.set(lifted, decompile(lifted, explain(lifted)));
  return made.get(lifted);
};
// Every other list came in as a whole.
const wholeOf = ({ initial }) =>
  [...initial.cells.values()].filter((v) => v instanceof Ref && v.what === 'Array' && v.id % 2).map((v) => v.id);
// A symbol stands for a value that nobody knows.
const given = (v) => (typeof v === 'symbol' ? { x: 0 } : valueOf(v, true));
const byNumber = ([a], [b]) => a - b;
const told = (made, { lines, call, args, unknown, cutTexts, names, missing, collections }) => {
  // In Rust each caller hands over the program without the values that its parameters begin with.
  const [code, withDefaults] = [withoutDefaults(made.code, made.params), made.code];
  const own = lines.map((line) => (line === withDefaults ? code : line));
  const cut = cutTexts.map(({ length, known }) => [length, known]);
  return [own, call, args, unknown, cut, [...names].sort(byNumber), missing, collections];
};

const lineOf = (lifted) => {
  let one;
  try {
    one = programOf(lifted);
  } catch {
    return liftOf(fresh(lifted)); // foundIn() fails for the same reason, and then the line is not used
  }
  const params = one.params.map(({ name, value }) => [name, given(value)]);
  const cells = [...one.initial.cells].map(([place, v]) => [place, given(v)]);
  const program = [withoutDefaults(one.code, one.params), params, cells, wholeOf(one), MOST];
  return liftOf(fresh(lifted), { program }, { hasBig: true });
};
const foundIn = (lifted) => {
  const one = programOf(lifted);
  const ways = [{}, { isWatched: true }, { heldFrom: new Set(wholeOf(one)) }];
  const scripts = ways.map((how) => told(one, peeled(one, lifted.globals, how)));
  return [...scripts, withTurns(withoutDefaults(one.code, one.params), MOST)];
};

test('the script of a program is the same in Rust', { skip: skip || noCore }, (t) =>
  compareLifts(t, 'script', lineOf, foundIn, { more: Object.entries({ ...RESULTS, ...GIVEN }) }),
);

test('a BigInt and a name such as "007" stay what they are', { skip: skip || noCore }, async () => {
  const scripts = {};
  for (const [name, script] of Object.entries(ONLY_IN_RUST)) {
    const [[lines, call]] = saysOf('script', [lineOf(await liftedFrom(script))])[0];
    scripts[name] = { lines, call };
  }
  assert.match(scripts['a BigInt'].call, /\b77n\)$/);
  const { lines } = scripts['a name that is a number'];
  assert.ok(lines.includes('o1[7] = 1;') && lines.includes('o1["007"] = 2;'), lines.join('\n'));
});
