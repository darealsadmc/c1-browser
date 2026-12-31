// The functions of Object and Reflect with an object of the script. They tell nothing of the browser, so they are no
// reading themselves, and they change nothing that they do not say. And a reading in the object is still found.
import assert from 'node:assert/strict';
import test from 'node:test';
import { follow } from '../src/taint.js';
import { run, skip } from './hook.js';

const FUNCTIONS = {
  create: 'Object.create(o)',
  'create of nothing': 'typeof Object.create(null)',
  'create with fields': 'Object.create(null, { a: { value: 5 } }).a',
  getPrototypeOf: 'Object.getPrototypeOf(o) === Object.prototype',
  setPrototypeOf: 'Object.setPrototypeOf(o, null) === o',
  getOwnPropertyNames: 'Object.getOwnPropertyNames(o).join()',
  getOwnPropertySymbols: 'Object.getOwnPropertySymbols(o).length',
  getOwnPropertyDescriptor: `Object.getOwnPropertyDescriptor(o, 'a').value`,
  getOwnPropertyDescriptors: 'Object.getOwnPropertyDescriptors(o).a.value',
  defineProperty: `Object.defineProperty(o, 'c', { value: 5, writable: true }).c`,
  defineProperties: 'Object.defineProperties(o, { c: { value: 5 }, e: { value: 6 } }).c',
  preventExtensions: 'Object.preventExtensions(o) === o',
  isExtensible: 'Object.isExtensible(o)',
  isFrozen: 'Object.isFrozen(o)',
  isSealed: 'Object.isSealed(o)',
  is: 'Object.is(o, o)',
  groupBy: `Object.groupBy([1, 2], (n) => (n % 2 ? 'x' : 'y')).x[0]`,
  'Reflect.ownKeys': 'Reflect.ownKeys(o).join()',
  'Reflect.deleteProperty': `Reflect.deleteProperty(o, 'd')`,
  'Reflect.defineProperty': `Reflect.defineProperty(o, 'c', { value: 5 })`,
  'Reflect.getOwnPropertyDescriptor': `Reflect.getOwnPropertyDescriptor(o, 'a').value`,
  'Reflect.getPrototypeOf': 'Reflect.getPrototypeOf(o) === Object.prototype',
  'Reflect.setPrototypeOf': 'Reflect.setPrototypeOf(o, null)',
  'Reflect.isExtensible': 'Reflect.isExtensible(o)',
  'Reflect.preventExtensions': 'Reflect.preventExtensions(o)',
  'Reflect.construct': 'Reflect.construct(Array, [1, 2]).length',
  'Reflect.construct of a function': 'Reflect.construct(function () { this.a = 5; }, []).a',
  propertyIsEnumerable: `o.propertyIsEnumerable('a')`,
  isPrototypeOf: 'Object.prototype.isPrototypeOf(o)',
  __lookupGetter__: `o.__lookupGetter__('a')`,
};
// What each part that was handed out is made of.
async function made(source) {
  const { recording } = await run(source, true, undefined, ['--steps']);
  const out = follow(recording.records).handed.filter(({ to }) => /\bfor$/.test(to));
  return [...new Set(out.flatMap((h) => h.pieces.flatMap((p) => [...p.from].map((one) => one.join(' ')))))];
}

for (const [name, code] of Object.entries(FUNCTIONS)) {
  test(`${name} is no reading and changes no field`, { skip }, async () => {
    const o = 'const o = { a: 1, d: 2 };';
    assert.deepEqual(await made(`${o} Symbol.for('' + (${code}));`), []);
    assert.deepEqual(await made(`${o} ${code}; Symbol.for('' + o.a);`), []);
  });
}

// `o.t` is the clock and `o.a` a constant.
const FOUND = {
  'in what was created': 'Object.create(o).t',
  'in a field of what was created': 'Object.create(null, { x: { value: o.t } }).x',
  'in fields with a name that was worked out': `Object.create(null, { ['x' + 1]: { value: o.t } }).x1`,
  'in a descriptor': `Object.getOwnPropertyDescriptor(o, 't').value`,
  'in all descriptors': 'Object.getOwnPropertyDescriptors(o).t.value',
  'behind defineProperty': `Object.defineProperty({}, 'x', { value: o.t, enumerable: true }).x`,
  'behind defineProperties': 'Object.defineProperties({}, { x: { value: o.t } }).x',
  'behind a getter of defineProperty': `Object.defineProperty({}, 'x', { get: () => o.t }).x`,
  'behind a getter of defineProperties': 'Object.defineProperties({}, { x: { get: () => o.t } }).x',
  'behind __defineGetter__': `(() => { const p = {}; p.__defineGetter__('x', () => o.t); return p.x; })()`,
  'behind a prototype that was set': 'Object.setPrototypeOf({}, o).t',
  'behind Reflect.setPrototypeOf': '(() => { const p = {}; Reflect.setPrototypeOf(p, o); return p.t; })()',
  'behind Reflect.defineProperty': `(() => { const p = {}; Reflect.defineProperty(p, 'x', { value: o.t }); return p.x; })()`,
  'in a group': `Object.groupBy([o.t], () => 'x').x[0]`,
  'in what Reflect.construct built': 'Reflect.construct(function (x) { this.x = x; }, [o.t]).x',
  'in a list that Reflect.construct built': 'Reflect.construct(Array, [o.t, 1])[0]',
  'as a name that was defined': 'Object.keys(Object.create(null, { [o.t]: { value: 1, enumerable: true } })).join()',
  'as a name': 'Object.getOwnPropertyNames({ [o.t]: 1 }).join()',
  'as a name for Reflect': 'Reflect.ownKeys({ [o.t]: 1 }).join()',
};
for (const [name, code] of Object.entries(FOUND)) {
  test(`a reading is found ${name}`, { skip }, async () => {
    const from = await made(`const o = { t: Date.now(), a: 1 }; Symbol.for('' + (${code}));`);
    assert.ok(
      from.some((one) => /^(Date\.now|unknown)/.test(one)),
      `made of ${JSON.stringify(from)}`,
    );
  });
}

test('an object of the language is asked for its version, which is a reading', { skip }, async () => {
  assert.match(String(await made(`Symbol.for(Object.getOwnPropertyNames(Math).join());`)), /getOwnPropertyNames/);
  assert.match(String(await made(`Symbol.for('' + Object.getOwnPropertyDescriptor(Math, 'PI').value);`)), /getOwn/);
});

// The name of a field stays what it was made of, also in another object. [program, sources of the name, of the value]
const [SURE, MAY] = ['Math.random:value', 'Math.random:maybe'];
const NAMES = {
  'the object itself': ['o', SURE, ''],
  spread: ['{ ...o, p: 1 }', SURE, ''],
  assign: ['Object.assign({ p: 1 }, o)', SURE, ''],
  'assign over another name': ['Object.assign({}, o, { p: 1 })', SURE, ''],
  'the rest of the fields': ['(({ q, ...rest }) => rest)(o)', MAY, MAY],
  'entries and back': ['Object.fromEntries(Object.entries(o))', MAY, MAY],
  'JSON and back': ['JSON.parse(JSON.stringify(o))', MAY, MAY],
  descriptors: ['Object.defineProperties({}, { [name]: { value: 5, enumerable: true } })', SURE, ''],
};
for (const [name, [code, ...want]] of Object.entries(NAMES))
  test(`a name made of a reading is found: ${name}`, { skip }, async () => {
    const { recording } = await run(
      `const name = 'f' + Math.random(), o = { [name]: 5, q: 1 }; Symbol.for(JSON.stringify(${code}));`,
      true,
      undefined,
      ['--steps'],
    );
    const { handed, odd } = follow(recording.records);
    assert.equal(odd, 0);
    const { pieces } = handed[0];
    const text = pieces.map((p) => p.text).join('');
    const at = (n) => {
      let end = 0;
      const { from } = pieces.find((p) => (end += p.text.length) > n);
      return [...from].map(([source, how]) => `${source}:${how}`).join(' ');
    };
    assert.deepEqual([at(text.indexOf('0.')), at(text.indexOf(':5') + 1)], want, text);
  });
// An object inside a copy is the same one as in the object it was copied from.
const SHARED = {
  'the rest of the fields': '(({ q, ...rest }) => rest)({ q: 1, l })',
  'entries and back': 'Object.fromEntries([["l", l]])',
  'a sorted copy': '[3, l].toSorted()',
  'deep inside': '(({ q, ...rest }) => rest)({ q: 1, o: { l } })',
  'a copy of a copy': '(({ q, ...rest }) => rest)(Object.fromEntries([["q", 1], ["l", l]]))',
};
for (const [name, code] of Object.entries(SHARED))
  for (const later of ['l[0] = Math.random()', 'l[0] = 5; Math.random()'])
    test(`${name}, then ${later}`, { skip }, async () => {
      const { recording } = await run(
        `const l = ['k'], c = ${code}; ${later}; Symbol.for(JSON.stringify(c));`,
        true,
        undefined,
        ['--steps'],
      );
      const from = follow(recording.records).handed.flatMap(({ pieces }) => pieces.flatMap((p) => [...p.from.keys()]));
      assert.deepEqual([...new Set(from)], later.startsWith('l[0] = M') ? ['Math.random'] : []);
    });
// The object with the name is inside another one, and a built-in made that one anew. [program, sources of the name]
const INSIDE = {
  'entries and back': ['Object.fromEntries(Object.entries({ a: o }))', MAY],
  'JSON and back': ['JSON.parse(JSON.stringify({ a: [o] }))', MAY],
  'in a group': ["Object.groupBy([o], () => 'x')", MAY],
  'only written': ['{ a: { b: o } }', SURE],
};
for (const [name, [code, want]] of Object.entries(INSIDE))
  test(`a name made of a reading is found inside: ${name}`, { skip }, async () => {
    const { recording } = await run(
      `const o = { p: 1, ['f' + Math.random()]: 2 }; Symbol.for(JSON.stringify(${code}));`,
      true,
      undefined,
      ['--steps'],
    );
    const { pieces } = follow(recording.records).handed[0];
    const from = pieces.filter(({ text }) => text.includes('0.')).flatMap((p) => [...p.from]);
    assert.deepEqual(
      from.map(([source, how]) => `${source}:${how}`),
      [want],
    );
  });
test('a name that the script wrote is no reading', { skip }, async () => {
  const code = `const r = Math.random(), o = { p: r, q: 1 }, s = JSON.stringify; Symbol.for(s({ ...o }) + s(Object.assign({}, o)));`;
  const { recording } = await run(code, true, undefined, ['--steps']);
  const { handed } = follow(recording.records);
  const mine = handed[0].pieces.filter(({ from }) => from.size).map(({ text }) => text);
  assert.ok(mine.length && mine.every((text) => /^[\d.e-]+$/.test(text)), mine.join(' '));
});
