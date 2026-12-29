// check_readable: two scripts that leave different things behind are not the same. Where something was not looked at,
// the answer says so.
import assert from 'node:assert/strict';
import test from 'node:test';
import { canLock } from '../src/locked-run.js';
import { twinSaid } from '../src/twin-answer.js';
import { twins } from '../src/twin-run.js';

const skip = !canLock() && 'needs Node 25';
const [PLUS, MINUS] = ['f(x) { return x + 1; }', 'f(x) { return x - 1; }'];
const both = (make) => [make(PLUS, 1), make(MINUS, 2)];
const FOUND = {
  'a function in an object on window': both((f) => `window.a = { ${f} };`),
  'a getter on window': both((_, n) => `Object.defineProperty(window, 'a', { get() { return ${n}; } });`),
  'a value that comes late': both((_, n) => `setTimeout(() => { window.a = ${n}; }, 50);`),
};
const PASSED_OVER = {
  // Never called
  'a method of a class on window': both((f) => `window.A = class { ${f} };`),
  'a method on a prototype': both((f) => `window.A = function () {}; A.prototype.f = function ${f};`),
  'a method of an object made by a class': both((f) => `window.a = new (class { ${f} })();`),
  'a function two objects deep': both((f) => `window.a = { b: { ${f} } };`),
  'a function in a list': both((f) => `window.a = [function ${f}];`),
  'a function put on Array.prototype': both((f) => `Array.prototype.last = function ${f};`),
  'a function put on Math': both((f) => `Math.f = function ${f};`),
  'a method that works on an object of its class': [
    'window.A = class { constructor() { this.n = 1; } f(x) { return this.n * x; } };',
    'window.A = class { constructor() { this.n = 1; } f(x) { return x; } };',
  ],
  'a static method': both((f) => `window.A = class { static ${f} };`),
  'a getter of a class': both((_, n) => `window.A = class { get a() { return ${n}; } };`),
  'a setter': both((_, n) => `window.a = { set b(x) { document.title = x + ${n}; } };`),
  'a function that a function returns': both((f) => `window.a = () => () => ({ ${f} });`),
  'a function that a function hands to the browser': both((f) => `window.a = () => document.b({ c: { ${f} } });`),
  'what a promise gives': both((_, n) => `window.a = Promise.resolve({ b: ${n} });`),
  'a function that a promise gives': both((f) => `window.a = Promise.resolve({ ${f} });`),
  'state that a call changes': both(
    (_, n) => `(() => { let k = 0; window.a = { b: 0, f() { this.b += ${n}; } }; })();`,
  ),
  // Never looked at
  'a symbol on window': both((_, n) => `window[Symbol.for('a')] = ${n};`),
  'a value on Object.prototype': both((_, n) => `Object.prototype.z = ${n};`),
  'a name of the page that is deleted': ['window.a = 1; delete window.atob;', 'window.a = 1;'],
  'a value six objects deep': both((_, n) => `window.a = { b: { c: { d: { e: { f: { g: ${n} } } } } } };`),
  'entry 450 of a list': both((_, n) => `window.a = Array.from({ length: 500 }, (_, i) => (i === 450 ? -${n} : i));`),
};

const stateOf = async ([a, b]) => (await twins(a, b)).state;
for (const [name, pair] of Object.entries(FOUND))
  test(`${name} is compared`, { skip }, async () => assert.equal(await stateOf(pair), 'different'));
for (const [name, pair] of Object.entries(PASSED_OVER))
  test(`${name} is not called the same`, { skip }, async () => assert.notEqual(await stateOf(pair), 'same'));

const MORE = {
  'whether two names hold one object': ['window.a = {}; window.b = a;', 'window.a = {}; window.b = {};'],
  'a value in a Map in a Set': both((_, n) => `window.a = new Set([new Map([[1, { b: ${n} }]])]);`),
  'the last byte of a buffer': both((_, n) => `window.a = new Uint8Array(5000).fill(${n}, 4999).buffer;`),
  'the end of a long text': both((_, n) => `window.a = 'x'.repeat(9000) + ${n};`),
  'a hole in a list': ['window.a = [1, , 2];', 'window.a = [1, undefined, 2];'],
  'a frozen object': ['window.a = Object.freeze({ b: 1 });', 'window.a = { b: 1 };'],
  'a hidden name': ["window.a = {}; Object.defineProperty(a, 'b', { value: 1 });", 'window.a = {};'],
  'what a class comes from': ['window.A = class extends Array {};', 'window.A = class {};'],
  'a further name on an error': both((_, n) => `window.a = Object.assign(new Error('x'), { code: ${n} });`),
  'a name defined on the document': both((_, n) => `Object.defineProperty(document, 'a', { value: ${n} });`),
  'a method called on another object': ['document.a.b();', 'document.a.b.call(navigator);'],
  'how a list is written as JSON': both((_, n) => `Array.prototype.toJSON = () => ${n};`),
};
for (const [name, pair] of Object.entries(MORE))
  test(`${name} is compared`, { skip }, async () => assert.equal(await stateOf(pair), 'different'));

const said = async (code) => twinSaid(await twins(code, code, { isCounted: true }), { isAlone: false });
test('what nobody can look into is named, and takes the plain "same" away', { skip }, async () => {
  for (const [code, left] of Object.entries({
    'window.a = new WeakMap();': /^what is inside of an object of the kind WeakMap or WeakSet/,
    'window.a = (function* () { yield 1; })();': /^what is inside of an object of the kind [\w ]*Generator/,
    'window.a = new Promise(() => {});': /^a promise that did not settle$/,
    'window.a = {}; let b = a; for (let n = 0; n < 1000; n++) b = b.b = {};':
      /^an object that is too large or too deep/,
    'window.a = () => a;\nfor (let n = 0; n < 400; n++) window[`f${n}`] = () => n;':
      /behind the first 1,000, \d+ times$/,
    'window.a = 1; nobody();': /^what comes after the error that ended it$/,
  })) {
    const { state, not_compared: list } = await said(code);
    assert.match(state, /^same only in what was compared, /, code);
    assert.equal(list.length, 1, `${code} ${list}`);
    assert.match(list[0], left);
  }
  const whole = await said('window.a = class { b() { return [1]; } };');
  assert.equal(whole.state, 'same, 1 of 1 functions reached');
  assert.equal(whole.not_compared, undefined);
});
