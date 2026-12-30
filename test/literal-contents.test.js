// What a list or an object holds that the code of a function spells out, by the text of the script. The answers are
// held against what the same text gives here.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Inner, literalReader } from '../src/literal-contents.js';
import { codesOf } from '../src/shadow.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const literalsOf = async (source) => {
  const [records] = await traceOf(source);
  const read = literalReader(records);
  const found = new Map();
  for (const code of codesOf(records).values()) {
    const makings = [...code.at.values()].filter((i) => /^Create(Array|Object)Literal$/.test(i.name));
    found.set(code.name, (length) => makings.map((i) => read(code, i.offset, length)));
  }
  return found;
};
// Text of a literal -> its entries that are there from the start
const TEXTS = {
  '{ a: x, b: 2, c: x + 1 }': { b: 2 },
  '{ a: x, 3: 8, 4: x, "5": "t" }': { 3: 8, 5: 't' },
  '[x, 2, -1, !0, null, "s\\n", `t`, 0x10 * 0x2 - 3, ~5]': [, 2, -1, true, null, 's\n', 't', 29, -6], // eslint-disable-line no-sparse-arrays
  '{ minus: -0, x }': { minus: -0 },
  '{ nothing: void 0, some: undefined, half: 1.5 }': { half: 1.5 },
  '{ f() {}, g: (y) => ({ other: y, a: 1 }), h: 3 }': { h: 3 },
  '{ a: [x, x], b: 4 }.b': { b: 4 },
  '{ a: 1, [x]: 2, b: 3, c: x }': { a: 1 }, // Behind a name that is worked out all are written by bytecodes
  '{ a: 1, b: x, ...{ c: x }, d: 4 }': { a: 1 },
};

test('the constants of a literal are those that V8 has in it', { skip }, async () => {
  const texts = Object.keys(TEXTS);
  const functions = texts.map((text, n) => `function f${n}(x) { return ${text}; }`);
  const found = await literalsOf(
    `(() => { ${functions.join('\n')}\n return [${texts.map((_, n) => `f${n}(7)`)}].length; })()`,
  );
  texts.forEach((text, n) => {
    const own = TEXTS[text];
    const length = Array.isArray(own) ? own.length : undefined;
    const [entries] = found.get(`f${n}`)(length);
    const expected = Object.keys(own).map((key) => [String(key), own[key]]);
    assert.deepEqual(entries?.map(([key, v]) => [String(key), v]).sort(), expected.sort(), text);
    const made = (0, eval)(`(x) => (${text.replace(/\.b$/, '')})`)(7); // Our own text
    for (const [key, v] of entries) assert.ok(Object.is(made[key], v), `${text}: ${key}`);
  });
});

test('nothing is said where the text leaves it open', { skip }, async () => {
  const texts = {
    'two that fit': 'return [{ a: x, b: 1 }, { a: x, b: 2 }];',
    'one with a constant in it that is not read': 'return { a: x, b: [1, 2n] };',
    'one with a name that is worked out': 'return [{ a: x, b: 1, [x]: 1 }, { a: x, b: 2, [x]: 1 }];',
    'one that takes others in': 'return [{ a: x, b: 1, ...x }, { a: x, b: 2, ...x }];',
  };
  const functions = Object.values(texts).map((body, n) => `function f${n}(x) { ${body} }`);
  const calls = functions.map((_, n) => `f${n}(7)`);
  const found = await literalsOf(`(() => { ${functions.join('\n')}\n return [${calls}].length; })()`);
  Object.keys(texts).forEach((name, n) =>
    assert.ok(
      !found
        .get(`f${n}`)()
        .some((own) => own?.length),
      name,
    ),
  );
});

test('two lists of another length are told apart by it', { skip }, async () => {
  const found = await literalsOf('(() => { function f(x) { return [[1, x], [2, 3, x]]; } return f(7).length; })()');
  assert.deepEqual(found.get('f')(2).slice(1), [[[0, 1]], [[0, 1]]]);
  assert.deepEqual(found.get('f')(3)[1], [[0, 2], [1, 3]]); // prettier-ignore
  assert.equal(found.get('f')()[1], null);
});

test('lists and objects of constants inside of a literal are known with all that lies in them', { skip }, async () => {
  const plain = (v) => {
    if (!(v instanceof Inner)) return v;
    const entries = v.entries.map(([key, x]) => [key, plain(x)]);
    return v.isList ? entries.map(([, x]) => x) : Object.fromEntries(entries);
  };
  const found = await literalsOf(
    '(() => { function f(x) { return { a: x, b: [1, [2, "t"]], c: { d: [], e: -3 } }; } return f(7).b.length; })()',
  );
  const [entries] = found.get('f')();
  assert.deepEqual(
    entries.map(([key, v]) => [key, plain(v)]),
    [
      ['b', [1, [2, 't']]],
      ['c', { d: [], e: -3 }],
    ],
  );
});

test('a literal inside of another one is not taken for one that a bytecode makes', { skip }, async () => {
  const found = await literalsOf('(() => { function f(x) { return [[7, 8, 9], x, 4]; } return f(7).length; })()');
  const [entries] = found.get('f')(3);
  assert.deepEqual(entries?.map(([key]) => key), [0, 2]); // prettier-ignore
  // Behind a name that is worked out it is made by a bytecode of its own.
  const behind = await literalsOf('(() => { function f(x) { return { a: 1, [x]: 2, b: [7, 8] }; } return f(7).a; })()');
  assert.ok(behind.get('f')(2).some((own) => own?.map(([, v]) => v).join() === '7,8')); // prettier-ignore
});
