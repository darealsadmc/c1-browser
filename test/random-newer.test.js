// Random programs of newer code before and after the clean-up, with all steps together and with each step alone, so
// that a fault names its step. Give others with C1_SEEDS=from-to.
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { deobfuscate, STEP_NAMES } from '../src/deobfuscate.js';
import { inTime, isTooLong } from './in-time.js';
import { newerProgram } from './newer-programs.js';

const [FROM, TO] = (process.env.C1_SEEDS ?? '1-300').split('-').map(Number);
const ALONE = 15; // Every one of these also goes through each step alone

// Shape and seed of programs that the clean-up once changed, one for each fault. A shape that is rewritten gives
// others.
const ONCE_WRONG = {
  caughtTop: [4],
  caughtTwice: [4],
  caughtVar: [4, 10],
  reference: [4],
  taggedReference: [2],
  referenceAsked: [4],
  typeofUnknown: [2],
  directive: [10],
  emptyBody: [3, 6, 9],
  unreadPattern: [4, 9, 10],
  unreadThrows: [4, 10],
  asyncUnread: [4],
  minified: [4],
};

function show(value) {
  if (typeof value === 'function') return 'function';
  if (typeof value === 'bigint' || typeof value === 'symbol') return String(value);
  try {
    return `${typeof value} ${Object.is(value, -0) ? '-0' : String(JSON.stringify(value))}`;
  } catch (e) {
    return `object ${e.name}`;
  }
}
const run = (code) => inTime((timeout) => runFor(timeout, code));
function runFor(timeout, code) {
  const said = [];
  const say = (x) => {
    said.push(show(x));
    return x;
  };
  const context = vm.createContext({ page: 'page', say }, { microtaskMode: 'afterEvaluate' });
  try {
    vm.runInContext(code, context, { timeout });
  } catch (e) {
    if (isTooLong(e, timeout)) throw e;
    said.push(`ended by ${e.name} ${e.code ?? ''}`);
    if (e.name === 'SyntaxError') said.push('no script');
  }
  return said.join('\n');
}
async function wrongWith(only, seeds, kinds) {
  const wrong = [];
  for (const seed of seeds) {
    const { code: before, used } = newerProgram(seed, kinds);
    const said = run(before);
    if (said.endsWith('no script')) continue; // Two shapes that do not go together
    const { code, notes } = await deobfuscate(before, { only });
    const failed = notes.filter((n) => /^the step|^stopped/.test(n));
    if (run(code) !== said || failed.length) wrong.push({ seed, used: used.join(), failed });
  }
  return wrong;
}

const all = Array.from({ length: TO - FROM + 1 }, (_, n) => FROM + n);
test('nearly all of the programs are scripts', () => {
  const none = all.filter((seed) => run(newerProgram(seed).code).endsWith('no script'));
  assert.ok(none.length <= all.length / 10, `${none.length} of ${all.length} are none`);
});
test(`programs ${FROM} to ${TO} do the same after the clean-up`, async () => {
  assert.deepEqual(await wrongWith(STEP_NAMES, all), []);
});
for (const [kind, seeds] of Object.entries(ONCE_WRONG))
  test(`${kind}: programs that once came out otherwise`, async () => {
    assert.deepEqual(await wrongWith(STEP_NAMES, seeds, [kind]), []);
  });
const some = all.filter((seed) => seed % ALONE === 0);
for (const step of STEP_NAMES)
  test(`${step} alone changes nothing that a program does`, async () => {
    assert.deepEqual(await wrongWith([step], some), []);
  });
