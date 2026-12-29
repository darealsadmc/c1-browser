// What the clean-up moves or drops: the script still does the same in the same order.
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { deobfuscate } from '../src/deobfuscate.js';

// f is used by nothing, so it goes to the end, with all that only it uses.
const BESIDE_UNUSED = {
  'a loop that also fills a list': 'for (var n = 0; n < 2; n++) { log = []; made.push(n); }',
  'a condition that does': 'if (made.length < 1) { log = []; made.push(7); }',
  'a declaration that does': 'var log = made.push(3), more = log;',
  'a loop that calls what fills it': 'function g(n) { made.push(n); } for (var n = 0; n < 2; n++) { log = []; g(n); }',
};
for (const [name, statement] of Object.entries(BESIDE_UNUSED))
  test(`${name} stays where it runs`, async () => {
    const source = `var made = [], log = []; function f(y) { log.push(y); } ${statement} made.join();`;
    const { code } = await deobfuscate(source);
    assert.equal(vm.runInNewContext(code), vm.runInNewContext(source), code);
    assert.match(code, /Nothing in this script uses what follows/);
  });

const DECLARED = {
  'with another value later': 'var c; if (1 > 2) { c = 5; } if (x) { c = 6; } return typeof c + c;',
  'with no other value': 'var c; if (1 > 2) { c = 5; } return typeof c + c;',
  'in a branch that always runs': 'var c; if (2 > 1) { c = x; } else { c = 7; } return typeof c + c;',
};
for (const [name, body] of Object.entries(DECLARED))
  test(`a variable first set in code that is dropped keeps its declaration, ${name}`, async () => {
    const source = `function run(x) { ${body} } run(0) + run(1) + typeof c;`;
    const { code } = await deobfuscate(source);
    assert.equal(vm.runInNewContext(code), vm.runInNewContext(source), code);
  });
