// Cleaned-up code has to give what the original gave, also where a name is read before its value or in a default.
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { deobfuscate } from '../src/deobfuscate.js';

const CASES = {
  'a default that reads an outer name, beside a variable of the body with that name':
    "var x = 'out'; function f(a = x) { var x = 'in'; return a + x; } f();",
  'a default that calls an outer function of the same name':
    'function g() { return 1; } function f(a = g()) { function g() { return 2; } return [a, g()].join(); } f();',
  'an object that is read before it exists':
    "function f() { try { return o.a; } catch { return 'none'; } } var was = f(); var o = { a: 1 }; was + f();",
  'an object that is made in one branch only':
    "function f(n) { if (n) { var o = { a: 1 }; } try { return o.a; } catch { return 'none'; } } f(0) + f(1);",
  'a list that is read before it exists':
    "function f() { try { return l[0]; } catch { return 'none'; } } var was = f(); var l = [4]; was + f();",
  'an object that is read by a function that an earlier call reaches through another one':
    "function g() { try { return o.a; } catch { return 'none'; } } function f() { return g(); } var was = f(); var o = { a: 1 }; was + f();",
  'an object in the first round of a loop':
    "function f() { var out = ''; for (var i = 0; i < 2; i++) { try { out += o.a; } catch { out += 'none'; } var o = { a: 1 }; } return out; } f();",
  'a default with a closure over a parameter that the body declares again':
    'function f(x, g = () => x) { var x = 2; return g() + x; } f(5);',
};
// Where the object certainly exists its values are put in.
const PUT = {
  'in the same function': "function f(n) { const o = { 'aB': 3, 'cD': (a, b) => a * b }; return o.cD(n, o.aB); } f(4);",
  'in a function that is called later': "var o = { 'aB': 3 }; function f(n) { return n * o.aB; } f(4);",
  'behind a call that does not reach it': "function g() { return 1; } g(); var o = { 'aB': 3 }; function f(n) { return n * o.aB; } f(4);", // prettier-ignore
};
for (const [name, source] of Object.entries(PUT)) {
  test(`values of an object are put in ${name}`, async () => {
    const { code } = await deobfuscate(source);
    assert.match(code, /n \* 3/);
    assert.equal(vm.runInNewContext(code), 12);
  });
}
for (const [name, source] of Object.entries(CASES)) {
  test(`clean-up keeps the result: ${name}`, async () => {
    const { code } = await deobfuscate(source);
    assert.equal(vm.runInNewContext(code), vm.runInNewContext(source), code);
  });
}
