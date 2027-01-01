// Places that look like a dispatcher by what they do: one of them calls many functions, and a number tells which.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BIT_VMS, bitVm } from './bit-vms.js';
import { saidOf, skip as noCore } from './built-core.js';
import { programOfCalls, programOfLateNumbers } from './calls-programs.js';
import { skip as noHook } from './hook.js';
import { wholeQuestion } from '../src/core.js';
import { stepsOf } from '../src/shadow.js';
import { traceOf } from '../src/step-traces.js';
import { sameAsStored } from './stored.js';

const [SEED, COUNT] = [3160, 40];
const skip = noCore || noHook;

const placesIn = (records) => saidOf('calls', { question: wholeQuestion(records), steps: stepsOf(records) });

test('the call that runs the handlers of VMs that read bits', { skip }, async () => {
  for (const kind of BIT_VMS) {
    const [records] = await traceOf(bitVm(kind)([3, 7, 1, 9, 4, 12, 5, 8, 2]));
    const [places, text] = placesIn(records);
    assert.ok(
      places.some((place) => place.position),
      kind,
    );
    assert.ok(text, kind);
  }
});

/** What is said of these programs stays as it was stored. Gives how many of them have a place with a position. */
async function asStored(name, programOf, count) {
  const sources = Array.from({ length: count }, (_, n) => programOf(SEED + n));
  const answers = [];
  for (const source of sources) answers.push(placesIn((await traceOf(source))[0]));
  sameAsStored(name, sources, answers);
  return answers.filter(([places]) => places.some((place) => place.position)).length;
}
test('random programs that call many functions', { skip }, async () => {
  const found = await asStored('calls-random', programOfCalls, COUNT);
  assert.ok(found > COUNT / 8, `${found} had a position`);
});
test('random programs with a number that tells more later', { skip }, async () => {
  const count = COUNT / 4;
  const found = await asStored('calls-late-numbers', programOfLateNumbers, count);
  assert.ok(found > count / 4, `${found} had a position`);
});

test('a field with a name of the page does not stand in the text about a place', { skip }, async () => {
  const source = programOfCalls(3166).replaceAll(/m\[7\]|m\['7'\]/g, 'm.pc');
  const [places, text] = placesIn((await traceOf(source))[0]);
  assert.match(places.find((place) => place.position).position.place, /\.pc$/);
  assert.match(text, / a field with a name tells which one/);
});
