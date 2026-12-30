// Functions of a handler that do their work over several calls, or that the language does without a bytecode for each
// step: a generator, an async function, `for (k in x)`, a class. A call of one stays a call, with its text before the
// program.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { skip } from './hook.js';
import { answer, KINDS, read, runs } from './one-instruction.js';

const INPUTS = [
  [[5, 12, 7, 30], 6, 11],
  [[1, 2, 3], 2, 0],
  [[8], 7, 9],
];
const RIGHT = {
  'a generator':
    'const all = function* () { yield y; yield x[0] * y; }; const it = all(); r[t] = it.next().value + "," + it.next().value;',
  'a generator that is declared':
    'function* all(n) { yield n; yield n * y; } const it = all(2); it.next(); r[t] = it.next().value;',
  'a generator that gets something back':
    'const all = function* () { const n = yield y; yield n + y; }; const it = all(); it.next(); r[t] = it.next(5).value;',
  'a function with for…in':
    'const names = (o) => { let n = ""; for (const k in o) n += k + o[k] * y; return n; }; r[t] = names({ a: x[0], b: y });',
};
for (const [kind, scriptOf] of Object.entries(KINDS))
  for (const [name, body] of Object.entries(RIGHT))
    test(`${kind}: ${name}`, { skip }, async () => {
      const source = scriptOf(body, '');
      const reading = await read(source, INPUTS[0]);
      assert.ok(reading.made, 'no program was found');
      for (const inputs of INPUTS)
        assert.equal(runs(reading, inputs, INPUTS[0]), answer(source, inputs), reading.made.code);
      assert.match(reading.state, /^(checked|fits)$/, reading.made.code);
    });

// The names of an object that came from outside are in no recording. That says nothing against the program.
test('a program is not wrong because the recording lacks the names of an object', { skip }, async () => {
  const body =
    'const names = (o) => { const l = []; for (const k in o) l.push(k); return l; }; r[t] = names(x).length * y;';
  const { made, state } = await read(KINDS.switch(body, ''), [{ a: 1, b: 2 }, 6, 11]);
  assert.ok(made, 'no program was found');
  assert.equal(state, 'open', made.code);
});
