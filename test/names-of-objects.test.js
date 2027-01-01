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

// Another object can have more names, or fewer.
for (const [kind, scriptOf] of Object.entries(KINDS))
  test(`${kind}: a loop over the names of a list has as many turns as another list has names`, { skip }, async () => {
    const source = scriptOf('let n = 0; for (const k in x) n += x[k]; r[t] = n;', '');
    const reading = await read(source, INPUTS[0]);
    assert.match(reading.state, /^(checked|fits)$/, String(reading.why));
    const { code, params } = reading.made;
    for (const x of [[4, 5, 9, 1], [1, 2, 3, 4, 5, 6], [1, 2], [], Array(40).fill(3)])
      assert.equal(runs(reading, [x, 6, 11], INPUTS[0]), answer(source, [x, 6, 11]), code);
    assert.equal(params.length, 1, code);
    const script = new Function(`return ${source}`)();
    const program = new Function('stopped', 'unexplained', `return (${code})`)(assert.fail, assert.fail);
    const below = Object.create({ up: 4 }, { z: { value: 3, enumerable: true }, hidden: { value: 9 } });
    for (const x of [{ b: 1, a: 2 }, { 2: 1, 1: 5, x: 4 }, below, 'abc', 7, {}, Object.assign([], { 0: 1, 2: 3 })])
      assert.equal(program(x), script(x, 6, 11), code);
  });

// The other loops of the language. Which of them has to be right and which one stops for another list, today.
const LOOPS = {
  right: {
    'for of a list': 'let n = 0; for (const v of x) n += v; r[t] = n;',
    'for of the entries of a list': 'let n = 0; for (const [i, v] of x.entries()) n += i * v; r[t] = n;',
    'for of a Set': 'let n = 0; for (const v of new Set(x)) n += v; r[t] = n;',
    'for of a Map': 'let n = 0; for (const [k, v] of new Map(x.map((v, i) => [i, v]))) n += k + v; r[t] = n;',
    'for of a text': 'let n = 0; for (const c of x.join("")) n += +c; r[t] = n;',
    'for of a generator':
      'const g = function* (l) { for (let i = 0; i < l.length; i++) yield l[i]; }; let n = 0; for (const v of g(x)) n += v; r[t] = n;',
    'a spread': 'r[t] = Math.max(0, ...x) + [...x].length;',
  },
  stops: {
    'for of that ends early': 'let n = 0; for (const v of x) { if (v > 20) break; n += v; } r[t] = n;',
    'a pattern with a rest': 'const [a, ...m] = x; let n = 0; for (const v of m) n += v; r[t] = n + m.length;',
    'an iterator of its own':
      'const it = { [Symbol.iterator]() { let i = 0; return { next: () => ({ done: i >= x.length, value: x[i++] }) }; } }; let n = 0; for (const v of it) n += v; r[t] = n;',
    'while over a list': 'let n = 0, i = 0; while (i < x.length) n += x[i++]; r[t] = n;',
  },
};
for (const [kind, scriptOf] of Object.entries(KINDS))
  for (const [what, loops] of Object.entries(LOOPS))
    for (const [name, body] of Object.entries(loops))
      test(`${kind}, with more entries and with fewer: ${name}`, { skip }, async () => {
        const source = scriptOf(body, '');
        const reading = await read(source, INPUTS[0]);
        assert.ok(reading.made, 'no program was found');
        for (const x of [[4, 5, 9, 1], [1, 2, 3, 4, 5, 6], [1, 2], []]) {
          const inputs = [x, 6, 11];
          let gave;
          try {
            gave = runs(reading, inputs, INPUTS[0]);
          } catch (e) {
            if (what === 'stops' && (e.isStop || /stopped|never went/.test(e.message))) continue;
            throw e;
          }
          assert.equal(gave, answer(source, inputs), reading.made.code);
        }
      });

// What was bound is not known where the call stands, so the list of the rest parameter is not made of its arguments.
for (const [kind, scriptOf] of Object.entries(KINDS))
  test(`${kind}: a function that was bound elsewhere gets a list by a spread`, { skip }, async () => {
    const own = 'const sum = ((...all) => all.length * 100 + all[0] + all[1]).bind(null, 3);';
    const { made, state } = await read(scriptOf('r[t] = sum(...x);', own), INPUTS[0]);
    assert.ok(!made || state === 'stopped', made?.code);
  });
