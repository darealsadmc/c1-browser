// What a list or an object holds that the code of a function spells out, by the text of the script. The answers are
// held against what the same text gives here.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { Inner, literalReader } from '../src/literal-contents.js';
import { resultOf } from '../src/run-script.js';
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
  '[x, 2, ...[3, x], 4, x]': [, 2], // eslint-disable-line no-sparse-arrays
  '((...all) => all)(3, x, ...[x], 5)': [3, ,], // eslint-disable-line no-sparse-arrays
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

// The number of a literal -> how it is written. `x` keeps the first bytecode behind it busy.
const PARTS = [
  (L) => `for (let i = 0, o = ${L()}; i < 1 && ${L()}; i++, o = ${L()}) { x = ${L()}; }`,
  (L) => `switch (${L()}.none) { case ${L()}.a1: x = ${L()}; break; case ${L()}: x = ${L()}; default: x = ${L()}; }`,
  (L) => `{ const { v = ${L()} } = ${L()}; x = v; }`,
  (L) => `({ w: y = ${L()} } = ${L()});`,
  (L) => `[y = ${L()}, [y] = [${L()}]] = [${L()}, void 0, ${L()}];`,
  (L) => `y[${L()}.none] = ${L()};`,
  (L) =>
    `{ class K extends (${L()}, Object) { [${L()}.none]() {} f = ${L()}; static g = ${L()}; static { x = ${L()}; } } }`,
  (L) => `try { x = ${L()}; if (y) throw ${L()}; } catch (e) { x = ${L()}; } finally { x = ${L()}; }`,
  (L) => `x = x ? { in: ${L()}, all: [${L()}, 5, [1, 2], { of: 3 }], more: ${L()} } : ${L()};`,
  (L) => `do { x = ${L()}; } while (${L()} === 5);`,
  (L) => `for (const { v = ${L()} } of [${L()}]) x = [v, ${L()}];`,
  (L) => `for (const v in ${L()}) x = ${L()};`,
  (L) => `x = [${L()}].concat(${L()}).at(...[${L()}, ${L()}], ${L()}, 1);`,
  (L) => `x = { get a() { return ${L()}; }, set a(v) {}, b: ${L()}, c: { d: 1 } };`,
  (L) => `x = \`\${${L()}}:\${${L()}}\` + ((p = ${L()}) => [${L()}])();`,
  (L) => `x = ${L()} && (${L()}, null) || ${L()};`,
];
const random = (seed) => () => (seed = (seed * 48271) % 0x7fffffff) / 0x7fffffff;
// `write` says how literal n looks.
function functionOf(seed, write) {
  const next = random(seed);
  let n = 0;
  const L = () => write(n++);
  const parts = Array.from({ length: 6 }, () => PARTS[Math.floor(next() * PARTS.length)](L));
  return `(function (x, y = ${L()}) { ${parts.join('\n')} return ${L()}; })(7)`;
}
test('literals that look alike are told apart by the order in which V8 makes them', { skip }, async () => {
  let known = 0;
  for (let seed = 1; seed <= 24; seed++) {
    // The name that a bytecode writes says which literal it is.
    const named = codesOf((await traceOf(functionOf(seed, (n) => `{ a${n}: x }`)))[0]);
    const alike = functionOf(seed, (n) => `{ id: ${n}, z: x }`);
    const [records] = await traceOf(alike);
    const read = literalReader(records);
    const others = [...codesOf(records).values()];
    [...named.values()].forEach((code, k) => {
      const all = [...code.at.values()];
      const same = [...others[k].at.values()];
      all.forEach((i, at) => {
        if (i.name !== 'CreateObjectLiteral') return;
        const by = all.slice(at + 1, at + 4).find((w) => w.name === 'DefineNamedOwnPropertyInLiteral');
        const number = /^a(\d+)$/.exec(code.constants[by?.operands[1]])?.[1];
        if (!number) return;
        const nth = all.slice(0, at).filter((w) => w.name === i.name).length;
        const own = read(others[k], same.filter((w) => w.name === i.name)[nth].offset);
        // The value of a field of a class: V8 makes a function for it that has no text of its own.
        const before = alike.slice(0, alike.indexOf(`{ id: ${number},`));
        if (own === null && /(\b[fg]|static \{\s*x) = $/.test(before)) return;
        assert.deepEqual(own, [['id', Number(number)]], `seed ${seed}\n${alike}`);
        known++;
      });
    });
  }
  assert.ok(known > 300, `${known} literals`);
});

test('nothing is said where the text leaves it open', { skip }, async () => {
  // V8 makes no code for what never runs, so the numbers do not fit together.
  const never = 'if (false) x = { c: x };';
  const texts = {
    'two that fit': `${never} return [{ a: x, b: 1 }, { a: x, b: 2 }];`,
    'one with a constant in it that is not read': 'return { a: x, b: [1, 2n] };',
    'one with a name that is worked out': `${never} return [{ a: x, b: 1, [x]: 1 }, { a: x, b: 2, [x]: 1 }];`,
    'one that takes others in': `${never} return [{ a: x, b: 1, ...x }, { a: x, b: 2, ...x }];`,
    'a getter in the place of a field': 'return { a: 2, get a() { return 1; }, b: 1 };',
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

test('the fields around a getter keep their order', { skip }, async () => {
  const found = await literalsOf('(function f(x) { return { a: 1, get g() { return 1; }, b: 2, c: x, d: 3 }; })(7)');
  assert.deepEqual(found.get('f')()[0], [
    ['a', 1],
    ['g', undefined, undefined],
    ['b', 2],
    ['d', 3, 'c'],
  ]);
});

test('from a name that is worked out on, nothing is a constant of the literal', { skip }, async () => {
  const found = await literalsOf(
    '(() => { function f(x) { return [{ a: x, b: 1 }, { c: 2, [x]: 1, a: x, b: 3 }]; } return f(7).length; })()',
  );
  assert.deepEqual(found.get('f')().slice(-2), [[['b', 1, 'a']], [['c', 2]]]);
});

test('two lists of another length are told apart by it', { skip }, async () => {
  const body = 'if (false) x = [4, 5, 6, x]; return [[1, x], [2, 3, x]];';
  const found = await literalsOf(`(() => { function f(x) { ${body} } return f(7).length; })()`);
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

// What a handler makes of two numbers with a literal
const FORMS = {
  'an object of what is worked out': '{ const q = { k: a, l: b }; h = q.k + q.l; }',
  'constants between fields that are written': 'h = JSON.stringify({ n: 5, k: a, m: 6, l: b, o: 7 });',
  'the names of the fields in their order': "h = Object.keys({ k: a, n: 5, l: 1 }).join('') + b;",
  'two lists that look alike': '{ const l = [7, b].concat([4, a]); h = l[0] * 1000 + l[2] * 10 + l[1] + l[3]; }',
  'a name that is worked out': "h = JSON.stringify({ n: 5, ['k' + b]: a, m: 6 });",
  'a number as a name': '{ const q = { n: 5, [b]: a }; h = q[b] * 3 + q.n; }',
  'an object with a getter beside another':
    '{ const g = b > 99 ? { get a() { return 3; } } : b, q = { k: a, n: 5 }; h = q.k + q.n + g; }',
};
const vm = (does) => (x) => `(function (x) {
  const c = [1, 5, 2, 3, 1, 9, 2, 3, 1, 2, 2, 5, 3, 1, 12, 2, 5, 3, 1, 6, 2, 4], s = [];
  let p = 0, h = x;
  while (true) switch (c[p++]) {
    case 1: s.push(c[p++]); break;
    case 2: { const b = s.pop(), a = h; ${does} break; }
    case 3: h = typeof h === 'string' ? h.length * 31 + h.charCodeAt(6) + h.charCodeAt(3) * 5 | 0 : h * 7 | 0; break;
    case 5: h = h + 85; break;
    case 4: return h;
  }
})(${x})`;
for (const [name, does] of Object.entries(FORMS))
  test(`a handler with ${name}`, { skip }, async () => {
    const make = vm(does);
    const choice = await chooseVm((await traceOf(make(6)))[0], resultOf);
    const { state, why } = readingOf(choice);
    // `fits` where the number does not come straight from an argument: then C1 tried no other one, and this test does.
    assert.match(state, /^(checked|fits)$/, why.join('; '));
    const { code, params } = decompile(choice.chosen.lifted, choice.chosen.explained);
    for (const x of [6, 0, 41, -3]) {
      const given = params.map(({ value }) => (value === 6 ? x : value));
      assert.equal((0, eval)(`(${code})`)(...given), (0, eval)(make(x)), `${x}\n${code}`);
    }
  });
