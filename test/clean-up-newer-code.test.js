// Programs with newer parts of the language, before and after the clean-up. Found with random programs that hold what
// those of plain-programs.js do not: patterns, block scopes, directives, classes, generators, optional chains.
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { deobfuscate } from '../src/deobfuscate.js';

function run(code) {
  const said = [];
  const say = (x) => {
    said.push(String(x));
    return x;
  };
  try {
    vm.runInNewContext(code, { say }, { timeout: 2000 });
  } catch (e) {
    said.push(`ended by ${e.name}`);
  }
  return said;
}

const HOLDER = "var o = { k: 'mine', f: function () { return this && this.k; } };";
const CASES = {
  'a method taken out of its object by a choice stays without this': [
    `${HOLDER} say((true ? o.f : 0)());`,
    `${HOLDER} say((!0 && o.f)());`,
    `${HOLDER} say((0 || o.f)());`,
    `${HOLDER} say((null ?? o.f)());`,
    `${HOLDER} say((true ? (0 || o.f) : 0)());`,
    `${HOLDER} say((false ? 0 : o['f'])());`,
    `${HOLDER} say((true ? o.f : 0)\`x\`);`,
    `${HOLDER} function w() { return o.f; } say((true ? w() : 0)());`,
    `${HOLDER} say(delete (true ? o.f : 0)); say(typeof o.f);`,
    'try { say(typeof (true ? nobody : 0)); } catch (e) { say(e.name); }',
    "var k = 1; function g() { var k = 2; return (true ? eval : 0)('k'); } say(g());",
  ],
  'a var with the name of the caught error writes the caught error': [
    'function f() { try { throw 2; } catch (_0x1) { var _0x1 = 3; say(_0x1); } } f();',
    'function f() { try { throw 2; } catch (e) { var e = 3; say(e); } return e; } say(f());',
    'function f() { try { throw 2; } catch (e) { var e; say(e); } say(e); } f();',
    'function f() { try { throw 2; } catch (e) { for (var e = 5; e < 7; e++) say(e); say(e); } say(e); } f();',
    'function f() { var e = 1; try { throw 2; } catch (e) { var e = 3; say(e); } say(e); } f();',
    'function f() { try { throw 2; } catch (e) { try { throw 9; } catch (e) { var e = 3; } say(e); } say(e); } f();',
    'function f() { try { throw 2; } catch (e) { try { throw 9; } catch (g) { var e = g; } say(e); } say(e); } f();',
    'try { throw 2; } catch (e) { var e = 3; say(e); } say(e);',
  ],
  'a text that only looks like use strict does not become it': [
    "function f() { '\\x75se strict'; return this === undefined; } say(f());",
    "'\\x75\\x73\\x65\\x20\\x73\\x74\\x72\\x69\\x63\\x74'; x = 1; say(x);",
    "function f() { 'use ' + 'strict'; return this === undefined; } say(f());",
    "function f() { ('use strict'); return this === undefined; } say(f());",
    "function f() { 0; 'use strict'; return this === undefined; } say(f());",
    "function f() { var z; 'use strict'; return this === undefined; } say(f());",
    "function f() { true ? 'use strict' : 0; return this === undefined; } say(f());",
    "function d(n) { return ['use strict'][n]; } function f() { d(0); return this === undefined; } say(f());",
    "function f() { 'use strict'; return this === undefined; } say(f());",
    "function f() { '\\x61'; 'use strict'; return this === undefined; } say(f());",
  ],
  'a pattern whose names nobody reads still runs': [
    'function f() { var [z] = [say(1)]; } f();',
    "function f() { var { z = say('default') } = {}; } f();",
    "function f() { var { z } = { get z() { return say('getter'); } }; } f();",
    'function f(p) { try { var { z } = p; } catch (e) { say(e.name); } } f();',
    'function f() { var [] = [say(1)]; var {} = { a: say(2) }; } f();',
    "function f() { let { [say('key')]: z } = {}; const [, ...y] = say([1, 2]); } f();",
    'function f() { var z = say(1), [y] = [say(2)]; } f();',
  ],
  'a function with an empty body still works out its parameters': [
    'function f(z = say(1)) {} f(); f(2);',
    'function f({ z = say(1) } = {}) {} f(); f(...[]);',
    'function f({ a }) {} try { f(null); } catch (e) { say(e.name); }',
    'function f(...[a = say(1)]) {} f();',
  ],
};
for (const [name, programs] of Object.entries(CASES))
  test(name, async () => {
    for (const code of programs) {
      const { code: made, notes } = await deobfuscate(code);
      assert.deepEqual(run(made), run(code), `${code}\nbecame ${made}`);
      assert.deepEqual(notes.filter((n) => /the step/.test(n)), []); // prettier-ignore
    }
  });
