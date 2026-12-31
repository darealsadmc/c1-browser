// What an instruction does with a value on its way: it is made to a text or to the name of a property, handed on by
// apply() or bind(), or thrown and caught. The inputs behind the recorded ones are of other kinds, since a formula can
// fit a text and be wrong for a number.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { skip } from './hook.js';
import { answer, KINDS, read, runs } from './one-instruction.js';

const INPUTS = [
  [['b', 'c', 'dd', 'e'], 'k', 'mm'],
  [[1, 2, 3], 4, 5],
  [['b', 7], null, 6],
  [[0, false], 1.5, 'k'],
];
const RIGHT = {
  'two values in a text': 'r[t] = `${x[0]}${y}`;',
  'a value that is an object': 'r[t] = `<${[y]}>`;',
  'the name of a property': 'r[t] = JSON.stringify({ [y]: x[0] });',
  'names before and behind it': 'r[t] = JSON.stringify({ a: 1, b: y, [y]: x[0], c: 3 });',
  apply: 'r[t] = ((a, b) => `${a}-${b}-${y}`).apply(null, x);',
  'apply with a list that is changed later':
    'const l = [y, x[0]]; r[t] = ((a, b) => `${a}-${b}`).apply(null, l); l[0] = 5;',
  bind: 'r[t] = ((a, b) => `${a}-${b}`).bind(null, y)(x[0]);',
  'what is thrown': 'try { throw y; } catch (e) { r[t] = `${e}!`; }',
  'an object that is thrown by a function':
    'const f = (a) => { throw { a, b: 1 }; }; try { f(y); } catch (e) { r[t] = `${e.a}${e.b}`; }',
  'what finally does on the way':
    'let n = 0; try { try { throw y; } finally { n = x[0]; } } catch (e) { r[t] = `${e}${n}`; }',
  'what is caught and changed':
    'try { throw y; } catch (e) { e = `${e}?`; r[t] = String(x.map((one) => `${one}${e}`)); }',
  'what is caught, and used by a function':
    'try { throw y; } catch (e) { r[t] = String(x.map((one) => `${one}${e}`)); }',
};
for (const [kind, scriptOf] of Object.entries(KINDS))
  for (const [name, body] of Object.entries(RIGHT))
    test(`${kind}: ${name}`, { skip }, async () => {
      const source = scriptOf(body, '');
      const reading = await read(source, INPUTS[0]);
      assert.ok(reading.made, 'no program was found');
      for (const inputs of INPUTS)
        assert.equal(runs(reading, inputs, INPUTS[0]), answer(source, inputs), reading.made.code);
      // Which property a name from outside means is taken for granted.
      assert.match(reading.state, /^(checked|fits|assumed)$/, reading.made.code);
    });

test('whether a function of the language throws stays a question', { skip }, async () => {
  const source = KINDS.switch('try { r[t] = JSON.parse(y); } catch (e) { r[t] = x[0]; }', '');
  const reading = await read(source, INPUTS[0]);
  for (const inputs of INPUTS) {
    let gave;
    try {
      gave = runs(reading, inputs, INPUTS[0]);
    } catch (e) {
      if (e.isStop) continue; // A way that nobody recorded
      throw e;
    }
    assert.equal(gave, answer(source, inputs), reading.made.code);
  }
});

// It is not followed so far, #561: C1 says that it does not know the way, and gives no wrong program.
const INTO_NOTHING = [
  'try { x[9].z = y; } catch { x[1] = y; } r[t] = x[1];',
  'try { null.z = y; } catch { x[1] = y; } r[t] = x[1];',
  'let n = 0; try { x[9][1] = y; n = 5; } catch { n = y; } r[t] = n;',
];
for (const [kind, scriptOf] of Object.entries(KINDS))
  test(`${kind}: a write into nothing that is caught`, { skip }, async () => {
    for (const body of INTO_NOTHING) {
      const reading = await read(scriptOf(body, ''), INPUTS[0]);
      assert.match(reading.state, /^(open|none)$/, body);
    }
  });
