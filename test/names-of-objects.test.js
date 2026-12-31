// `for (const k in x)` in a handler itself: the names are a list that the program makes at the beginning of the loop.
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
  'names and values': 'const o = { a: x[0], b: y }; let n = ""; for (const k in o) n += k + o[k]; r[t] = n;',
  'names in a list': 'const l = []; for (const k in { a: x[0], b: y }) l.push(k); r[t] = l.join() + y;',
  'the last name': 'const o = { a: x[0], [`k${y}`]: 1 }; let n; for (n in o); r[t] = n;',
  'the first name alone': 'let n; for (n in { [`k${y}`]: 1, a: 2 }) break; r[t] = n;',
  'an object without names': 'let n = y; for (const k in {}) n += k; r[t] = n;',
  'nothing to go over': 'let n = y; for (const k in null) n += k; r[t] = n;',
  'names of a text': 'let n = ""; for (const k in "abc") n += k + y; r[t] = n;',
  'one loop in another':
    'let n = ""; for (const k in { a: 1, b: 2 }) for (const j in { c: y, d: x[0] }) n += k + j; r[t] = n + y;',
  'names from above':
    'const o = { own: y }; Object.setPrototypeOf(o, { up: x[0] }); let n = ""; for (const k in o) n += k; r[t] = n + y;',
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

// Another input can go another way here. Then the program has to stop, and not give something else.
const REST = {
  'a name is gone before its turn':
    'const o = { a: 1, b: 2, c: 3 }; let n = ""; for (const k in o) { if (y > 6) delete o.b; n += k; } r[t] = n;',
  'a name is gone before a loop inside of the loop':
    'const o = { a: y, b: x[0], c: y }; let n = ""; for (const k in o) { if (k === "a" && y > 6) delete o.b; for (const j in { d: y }) n += k + j; } r[t] = n;',
  'a name is gone for another input':
    'const o = { a: 1, k7: 2 }; let n = ""; for (const k in o) { delete o[`k${y}`]; n += k; } r[t] = n;',
  'a name is gone for another input, before a loop inside':
    'const o = { a: y, k7: x[0] }; let n = ""; for (const k in o) { delete o[`k${y}`]; for (const j in { d: y }) n += k + j; } r[t] = n;',
  'a name is taken out by its own round':
    'const o = { a: 1, b: 2 }; let n = ""; for (const k in o) { n += k; delete o[k]; } r[t] = n + y;',
  'a name is taken out by a function of the language':
    'const o = { a: 1, b: 2 }; let n = ""; for (const k in o) { if (y > 6) Reflect.deleteProperty(o, "b"); n += k; } r[t] = n;',
  'more names for another input':
    'const o = { a: 1 }; if (y > 6) o.b = 2; let n = ""; for (const k in o) n += k; r[t] = n;',
  'some names are left out':
    'const o = { a: x[0], b: y }; let n = ""; for (const k in o) if (o[k] > 5) n += k; r[t] = n;',
  'an entry that is taken off a list':
    'const l = [1, 2, y]; let n = ""; for (const k in l) { if (k === "0" && y > 6) l.pop(); n += k; } r[t] = n;',
  'a list that is made shorter':
    'const l = [1, 2, y]; let n = ""; for (const k in l) { if (k === "0" && y > 6) l.length = 1; n += k; } r[t] = n;',
  'names of what came from outside': 'let n = ""; for (const k in x) n += k; r[t] = n + y;',
};
for (const [kind, scriptOf] of Object.entries(KINDS))
  for (const [name, body] of Object.entries(REST))
    test(`${kind}, never wrong: ${name}`, { skip }, async () => {
      const source = scriptOf(body, '');
      const reading = await read(source, INPUTS[0]);
      const { made, state } = reading;
      if (!made || !/^(checked|fits)$/.test(state)) return;
      for (const inputs of INPUTS) {
        let gave;
        try {
          gave = runs(reading, inputs, INPUTS[0]);
        } catch (e) {
          if (e.isStop || /stopped/.test(e.message)) continue;
          throw e;
        }
        assert.equal(gave, answer(source, inputs), made.code);
      }
    });

// The end of the loop is a question of its own: another object can have more names, or fewer.
for (const [kind, scriptOf] of Object.entries(KINDS))
  test(`${kind}: a list with more entries stops behind the last name of the recording`, { skip }, async () => {
    const source = scriptOf('let n = 0; for (const k in x) n += x[k]; r[t] = n;', '');
    const reading = await read(source, INPUTS[0]);
    assert.match(reading.state, /^(checked|fits)$/, String(reading.why));
    const other = [[4, 5, 9, 1], 6, 11];
    assert.equal(runs(reading, other, INPUTS[0]), answer(source, other), reading.made.code);
    for (const x of [[1, 2, 3, 4, 5, 6], [1, 2], []])
      assert.throws(
        () => runs(reading, [x, 6, 11], INPUTS[0]),
        (e) => e.isStop || /stopped|never went/.test(e.message),
      );
  });
