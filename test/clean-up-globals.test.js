// What a script declares at its top is there for every other script of the page. Whether one of them reads it cannot be
// seen in the script itself, so it has to stay, as functions that nothing calls do.
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { deobfuscate } from '../src/deobfuscate.js';

const LOOP = 'while (s.at != 9) { switch (s.at) { case 1: seen(1); s.at = 4; break; case 4: seen(4); s.at = 9; } }';
/** What two scripts of one page say, one after the other. */
function run(first, second) {
  const said = [];
  const context = vm.createContext({ seen: (x) => said.push(x) });
  for (const code of [first, second]) {
    try {
      vm.runInContext(code, context);
    } catch (error) {
      said.push(error.name);
    }
  }
  return said;
}

for (const [name, first, second] of [
  ['an object', 'var config = { a: 1, b: 2 }; seen(config.a);', 'seen(config.b);'],
  ['an object declared with const', 'const config = { a: 1, b: 2 }; seen(config.a);', 'seen(config.b);'],
  ['a list', 'var names = ["a", "b"]; seen(names[0]);', 'seen(names[1]);'],
  ['functions in an object', 'var ops = { add: function (a, b) { return a + b; } }; seen(ops.add(1, 2));', 'seen(ops.add(3, 4));'], // prettier-ignore
  ['a function', 'function add(a, b) { return a + b; }', 'seen(add(1, 2));'],
  ['a function that is used here', 'function add(a, b) { return a + b; } seen(add(1, 2));', 'seen(add(1, 3));'],
  ['a parameter that no call here gives', 'function f(a, b) { if (!b) { b = 1; } seen(a + b); } f(1);', 'f(1, 5);'],
  ['an object that only chooses the way of a loop', `var s = { at: 1, b: 2 }; ${LOOP}`, 'seen(s.b);'],
  ['a state', `var s = 1; ${LOOP.replaceAll('s.at', 's')}`, 'seen(typeof s);'],
  ['a state in the head of the loop', 'for (var s = 1; s != 9; ) { switch (s) { case 1: seen(1); s = 4; break; case 4: seen(4); s = 9; } }', 'seen(s);'], // prettier-ignore
  ['a state that a condition decides', `var s = 1; while (true) { switch (s) { case 1: seen(1); s = this.x ? 4 : 5; continue; case 4: seen(4); s = 9; } break; }`, 'seen(s);'], // prettier-ignore
  ['a state that the loop declares', 'var more; do { var a = 0; if (!a) seen(1); } while (more);', 'seen(a);'],
  ['a variable of a block that never runs', `var s = 1; ${LOOP.replaceAll('s.at', 's').replace('case 4:', 'case 7: var x; case 4:')}`, 'seen(x);'], // prettier-ignore
  [
    'a function with a loop, for other values',
    `function f(p) { ${LOOP.replaceAll('s.at', 'p')} } f(1);`,
    'f(4); f(9);',
  ],
  [
    'a function with a loop whose state is its own',
    `function f(p) { var s = p; ${LOOP.replaceAll('s.at', 's')} } f(1);`,
    'f(4); f(9);',
  ],
  ['a function with an ordinary loop', 'function f(p) { var i = 0; while (i++ < 2) seen(p) ? 0 : 0; } f();', 'f(4);'],
  ['a state as it is afterwards', `var s = 1; ${LOOP.replaceAll('s.at', 's')}`, 'seen(s);'],
  ['a name without a meaning', 'var _0x1a2b = 1; function _0x3c4d() { return _0x1a2b; } seen(_0x3c4d());', 'seen(_0x1a2b + _0x3c4d());'], // prettier-ignore
  ['a variable that nothing gives a value', 'var later; seen(1);', 'later = 2; seen(later);'],
  ['an order of blocks that ends early', "var o = '1|0|2'.split('|'), i = 0; while (true) { switch (o[i++]) { case '0': seen(0); throw 1; case '1': seen(1); continue; } break; }", 'seen(i);'], // prettier-ignore
  ['an order with a block that is not there', "var o = '1|5|1'.split('|'), i = 0; while (true) { switch (o[i++]) { case '1': seen(1); continue; } break; }", 'seen(i);'], // prettier-ignore
  ['an order of blocks', "var o = '1|0'.split('|'), i = 0; while (true) { switch (o[i++]) { case '0': seen(0); continue; case '1': seen(1); continue; } break; }", 'seen(o.length); seen(i);'], // prettier-ignore
])
  test(`another script still finds ${name}`, async () => {
    const { code, notes } = await deobfuscate(first);
    assert.deepEqual(run(code, second), run(first, second), code);
    assert.ok(!notes.some((n) => n.startsWith('the step')), notes.join());
  });

test('a function of another script can read them while this one runs', async () => {
  const first = 'var config = { a: 1, b: 2 }; seen(config.a); show();';
  const { code, notes } = await deobfuscate(first);
  const both = (text) => run('function show() { seen(config.b); }', text);
  assert.deepEqual(both(code), both(first));
  assert.match(notes.join(), /^1 global variables are not used by this script any more, but another script could/);
});

test('what is taken for sure about the other scripts is said', async () => {
  const { notes } = await deobfuscate('var config = { a: 1 }; later(function () { seen(config.a); });');
  assert.match(notes.join(), /values of 1 global variables stand in functions now: taken that no other script changes/);
});

test('a script that is alone, and a module, keep nothing that is not used', async () => {
  const source = 'var config = { a: 1, b: 2 }; seen(config.a);';
  assert.equal((await deobfuscate(source, { isAlone: true })).code.trim(), 'seen(1);');
  assert.doesNotMatch((await deobfuscate(`${source} export {};`)).code, /config/);
});
