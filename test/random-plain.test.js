// Random ordinary programs before and after the clean-up, with all steps together and with each step alone, so that a
// fault names its step. What the script says and throws has to stay, and so has everything that a second script of the
// page then finds. Give others with C1_SEEDS=from-to.
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { deobfuscate, STEP_NAMES } from '../src/deobfuscate.js';
import { inTime, isTooLong } from './in-time.js';
import { plainProgram } from './plain-programs.js';

const [FROM, TO] = (process.env.C1_SEEDS ?? '1-150').split('-').map(Number);
const ALONE = 6; // Every sixth program also goes through each step alone

function show(value) {
  if (typeof value === 'function') return 'function';
  return `${typeof value} ${Object.is(value, -0) ? '-0' : String(JSON.stringify(value))}`;
}
const run = (code, program) => inTime((timeout) => runFor(timeout, code, program));
function runFor(timeout, code, { second, names }) {
  const said = [];
  const say = (x) => {
    said.push(show(x));
    return x;
  };
  const context = vm.createContext({ page: 'page', other: 'other', say });
  const tried = (text) => {
    try {
      return vm.runInContext(text, context, { timeout });
    } catch (e) {
      if (isTooLong(e, timeout)) throw e;
      said.push(`ended by ${e.name} ${e.code ?? ''}`);
      return undefined;
    }
  };
  tried(code);
  tried(second);
  for (const name of names) said.push(`${name}: ${show(tried(name))}`);
  return said.join('\n');
}
async function wrongWith(only, seeds) {
  const wrong = [];
  for (const seed of seeds) {
    const program = plainProgram(seed);
    const before = run(program.first, program);
    assert.doesNotMatch(before, /TIMEOUT/, `program ${seed} never ends`);
    const { code, notes } = await deobfuscate(program.first, { only });
    const failed = notes.filter((n) => /^the step|^stopped/.test(n));
    if (run(code, program) !== before || failed.length) wrong.push({ seed, failed });
  }
  return wrong;
}

const all = Array.from({ length: TO - FROM + 1 }, (_, n) => FROM + n);
test(`programs ${FROM} to ${TO} do the same after the clean-up`, async () => {
  assert.deepEqual(await wrongWith(STEP_NAMES, all), []);
});
const some = all.filter((seed) => seed % ALONE === 0);
for (const step of STEP_NAMES)
  test(`${step} alone changes nothing that a program does`, async () => {
    assert.deepEqual(await wrongWith([step], some), []);
  });
