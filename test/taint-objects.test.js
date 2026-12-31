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
