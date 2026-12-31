// What belongs to one call of a program is variables of it, wherever its interpreter keeps it. See src/call-frames.js.
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { FORMS, HOSTILE, INSIDE, TAKEN_APART } from './frame-forms.js';
import { skip } from './hook.js';

const SEEN = 7;
async function read(source) {
  const choice = await chooseVm((await traceOf(`${source}\nf(${SEEN});`))[0], resultOf);
  const reading = readingOf(choice);
  if (!choice.chosen?.lifted) return { reading };
  return { reading, made: decompile(choice.chosen.lifted, choice.chosen.explained) };
}
// A list or an object that the program began with, as far as it read it.
function heldBy({ id, what }, { initial }) {
  const list = what === 'Array' ? [] : {};
  for (const [place, v] of initial.cells) {
    const [holder, key] = place.split('.');
    if (holder === String(id) && key !== 'length') list[key] = v;
  }
  return list;
}
// { right, wrong, stops } over inputs that the recording did not have.
function compare(source, made) {
  const f = vm.runInThisContext(`(() => { ${source}\nreturn f; })()`);
  const stop = (why) => {
    throw new Error(`stops: ${why}`);
  };
  const g = vm.runInThisContext(`(function (stopped, unexplained) { return ${made.code}; })`)(stop, stop);
  const at = made.params.findIndex((p) => p.value === SEEN);
  const found = { right: 0, wrong: 0, stops: 0 };
  for (let x = -2; x <= 17; x++) {
    const objects = new Map(); // Two parameters can be one list
    const held = (v) => objects.get(v.id) ?? objects.set(v.id, heldBy(v, made)).get(v.id);
    const given = made.params.map((p, n) =>
      n === at ? x : /^(Array|object)$/.test(p.value?.what) ? held(p.value) : p.value,
    );
    let is;
    try {
      is = g(...given);
    } catch {
      found.stops++;
      continue;
    }
    found[Object.is(is, f(x)) ? 'right' : 'wrong']++;
  }
  return found;
}

for (const [name, source] of Object.entries(FORMS)) {
  test(`frames ${name}: a function with a parameter, and no stack`, { skip }, async () => {
    const { reading, made } = await read(source);
    // Nothing shows that the address to go back to is the one of the call in every run.
    assert.equal(reading.state, 'assumed', JSON.stringify(reading));
    assert.deepEqual(compare(source, made), { right: 20, wrong: 0, stops: 0 }, made.code);
    assert.ok(made.code.split('\n').length <= 17, made.code);
    assert.doesNotMatch(made.code.split('\n').slice(2).join('\n'), /push|length|\[/, made.code);
  });
}

// #415: `[p, a] = q.pop()` asks the frame for its iterator.
for (const [name, source] of Object.entries(TAKEN_APART)) {
  test(`frames in lists that are taken apart ${name}`, { skip }, async () => {
    const { reading, made } = await read(source);
    assert.equal(reading.state, 'assumed', JSON.stringify(reading));
    assert.deepEqual(compare(source, made), { right: 20, wrong: 0, stops: 0 }, made.code);
  });
}

// #545, #546 and #547: the variable or object is the same one in both, and each has a list of frames of its own.
for (const [name, source] of Object.entries(INSIDE)) {
  test(`a program inside of another one gets what a function left ${name}`, { skip }, async () => {
    const { reading, made } = await read(source);
    assert.match(reading.state, /^(checked|fits|assumed)$/, JSON.stringify(reading));
    assert.deepEqual(compare(source, made), { right: 20, wrong: 0, stops: 0 }, made.code);
  });
}

// In these an input decided something before the first instruction, or decides where a function goes back to. The
// program is only right for the way that the recording shows, and may not say that it is more.
const DECIDED = new Set([
  'the input chooses a list',
  'a register begins with something of the input',
  'the input chose what a register begins with',
  'the program changes where it goes back to',
]);
for (const [name, source] of Object.entries(HOSTILE)) {
  test(`frames: ${name}`, { skip }, async () => {
    const { reading, made } = await read(source);
    if (!made) return assert.equal(reading.state, 'none');
    const { wrong } = compare(source, made);
    const isHonest = DECIDED.has(name) && !/^(checked|fits)$/.test(reading.state);
    assert.ok(wrong === 0 || isHonest, `${JSON.stringify(reading)}\n${made.code}`);
  });
}

// The number that the recording had is right for one input only, so it stays a parameter and is not written down.
for (const [name, value] of [
  ['a register begins with something of the input', (SEEN * 2 + 1) % 10],
  ['the input chose what a register begins with', 9],
]) {
  test(`frames: ${name}, and the code says so`, { skip }, async () => {
    const { made } = await read(HOSTILE[name]);
    assert.deepEqual(
      made.params.map((p) => p.value),
      [value],
      made.code,
    );
  });
}
