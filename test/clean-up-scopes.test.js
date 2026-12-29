// Cleaned-up code has to give what the original gave, also where a name is read before its value or in a default.
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { deobfuscate } from '../src/deobfuscate.js';

const TODO = { todo: 'Opaque constant folding' };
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
};
for (const [name, source] of Object.entries(CASES)) {
  test(`clean-up keeps the result: ${name}`, TODO, async () => {
    const { code } = await deobfuscate(source);
    assert.equal(vm.runInNewContext(code), vm.runInNewContext(source), code);
  });
}
