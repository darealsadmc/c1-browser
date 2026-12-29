// check_readable: a script and its readable form run apart from everything, with the same made-up browser, and what
// they do is compared.
import assert from 'node:assert/strict';
import test from 'node:test';
import { deobfuscate } from '../src/deobfuscate.js';
import { canLock } from '../src/locked-run.js';
import { twins } from '../src/twin-run.js';
import { desk } from './desk.js';
import { plainProgram } from './plain-programs.js';

const skip = !canLock() && 'needs Node 25';
const linesOf = async (code, more) => (await twins(code, code, more)).original.lines.map(([, text]) => text);

// The same up to here. One that ended with an error did not do all that it could.
const isSame = (state) => state === 'same' || state === 'same so far';

const PAIRS = {
  'what it writes': ['document.title = 1;', 'document.title = 2;'],
  'what it hands over': ["fetch('/a', { body: [1, 2] });", "fetch('/a', { body: [1, 3] });"],
  'what it reads': ['navigator.userAgent;', 'navigator.platform;'],
  'the order of two reads': ['screen.width; screen.height;', 'screen.height; screen.width;'],
  'a function for later': [
    'setTimeout(function () { document.a = 1; });',
    'setTimeout(function () { document.a = 2; });',
  ],
  'a handler on an element': [
    "document.createElement('a').onclick = function (e) { document.a = e.type; };",
    "document.createElement('a').onclick = function (e) { document.a = e.kind; };",
  ],
  'code after await': [
    "(async function () { document.a = await (await fetch('/a')).text(); })();",
    "(async function () { document.a = 1 + await (await fetch('/a')).text(); })();",
  ],
  'a variable at the top': ['var a = { b: [1, 2] };', 'var a = { b: [1, 2, 3] };'],
  'a const at the top': ['const a = 1;', 'const a = 2;'],
  'a name it makes without var': ['a = 1;', 'a = 2;'],
  'a function at the top': ['function f(a, b) { return a + b; }', 'function f(a, b) { return a - b; }'],
  'a property put on window': ['(function () { window.a = 1; })();', '(function () { window.a = 2; })();'],
  'a property put on this': ['(function () { this.a = { b: 1 }; })();', '(function () { this.a = { b: 2 }; })();'],
  'a value of the page that is replaced': ['window.atob = 1;', 'window.atob = 2;'],
  'a function in an object on window': [
    'window.a = { n: 2, f(x) { return this.n + x; } };',
    'window.a = { n: 2, f(x) { return this.n - x; } };',
  ],
  'an error of its own': ["throw new Error('a');", "throw new Error('b');"],
  'an error at the end': ['var a = 1;', 'var a = 1; missing;'],
  '0 and -0': ['document.a = 0;', 'document.a = -0;'],
  'a long text': ["document.a = 'x'.repeat(5000) + 'a';", "document.a = 'x'.repeat(5000) + 'b';"],
  'one more time': ['var a = Date.now();', 'Date.now(); var a = Date.now();'],
};
for (const [name, [first, second]] of Object.entries(PAIRS))
  test(`a difference is found: ${name}`, { skip }, async () => {
    assert.equal((await twins(first, first)).state, name === 'an error of its own' ? 'same so far' : 'same');
    const { state, first: parted } = await twins(first, second);
    assert.equal(state, 'different');
    assert.notEqual(parted.original, parted.readable);
  });

test('values that are given are told exactly', { skip }, async () => {
  const lines = await linesOf(
    `document.a = [1n, undefined, , -0, 'ü', /x/g, new Uint8Array(2), new Map([[1, 2]]), new Date(5), { get b() { return 1; } }];
     var c = {}; c.c = c; document.b = c; document.c = btoa(atob('aGk=')) + new TextDecoder().decode(new TextEncoder().encode('ü€'));`,
  );
  assert.equal(
    lines[0],
    'document.a = [1n, undefined, 3: -0, 4: "ü", 5: RegExp {/x/g, lastIndex~^: 0}, 6: Uint8Array {2 entries: 0 0}, 7: Map {1 => 2}, 8: Date {5}, 9: {b: get function #1 set undefined}, length~^: 10]',
  );
  assert.equal(lines[1], 'document.b = {c: (the object at document.b)}');
  assert.equal(lines[2], 'document.c = "aGk=ü€"');
});

test('names of variables in an error of the language do not count', { skip }, async () => {
  assert.equal((await twins('var a = {}; a.b.c;', 'var a = {}; (a.b)["c"];')).state, 'same so far');
  const renamed = await twins('(function () { var _0x1; _0x1.b; })();', '(function () { var v1; v1.b; })();');
  assert.equal(renamed.state, 'same so far');
});

test('a script that does not end is neither the same nor different', { skip }, async () => {
  const { state, why, same } = await twins('document.a = 1; for (;;);', 'document.a = 1; while (true) {}', {
    seconds: 1,
  });
  assert.equal(state, 'undecided');
  assert.match(why, /both scripts were stopped/);
  assert.equal(same, 1);
  const parted = await twins('document.a = 1; for (;;);', 'document.a = 2; for (;;);', { seconds: 1 });
  assert.equal(parted.state, 'different');
  assert.equal((await twins('for (;;) document.a = 1;', 'for (;;) document.a = 1;')).state, 'undecided');
});

test('the script finds nothing of Node and nothing of this computer', { skip }, async () => {
  const code = `document.a = [typeof process, typeof require, typeof Buffer, typeof module];
    var said = 'nothing';
    function out(e) { try { said = typeof e.constructor.constructor('return process')(); } catch (x) { said = 'refused'; } document.b = said; }
    try { import('node:fs').then(out, out); } catch (e) { out(e); }
    try { document.c = typeof this.constructor.constructor('return this')().process; } catch (e) { document.c = 'refused'; }
    try { null.x; } catch (e) { out(e); }
    document.d = eval('1 + 1');`;
  const lines = await linesOf(code);
  assert.ok(lines.includes('document.a = ["undefined", "undefined", "undefined", "undefined"]'));
  assert.ok(lines.includes('document.c = "undefined"'), lines.join('\\n'));
  assert.ok(lines.includes('document.d = 2'));
  assert.ok(!lines.some((x) => x.includes('"object"')), lines.join('\\n'));
});

test('ordinary programs and what the clean-up makes of them', { skip }, async () => {
  const parted = [];
  for (let seed = 1; seed <= 8; seed++) {
    const { first: source } = plainProgram(seed);
    const found = await twins(source, (await deobfuscate(source)).code);
    if (isSame(found.state)) {
      assert.ok(found.same > 3);
      continue;
    }
    // docs/TRACER.md names one difference that is allowed: after an error inside of a flattened loop at the top, the
    // variable that held its state. Everything but the variables has to be the same then.
    parted.push(seed);
    assert.ok(
      found.original.lines.some(([kind]) => kind === 'end'),
      `${seed}: ${JSON.stringify(found.first)}`,
    );
    assert.match(found.first.original, /^i\d+ is \d+$/);
    const { code } = await deobfuscate(source, { isAlone: true });
    assert.ok(isSame((await twins(source, code, { isAlone: true })).state), String(seed));
  }
  assert.deepEqual(parted, [4, 6]);
});

test('the verb says what was compared and what was not', { skip }, async (t) => {
  const { call, file } = desk(t, { typed: true });
  const script = file(
    'a.js',
    'var _0x1 = [2]; var kept = { a: 1 }; document.title = _0x1[0]; function add(a, b) { return a + b; }',
  );
  const said = await call('check_readable', { script, calls: ['add(4, 5)'] });
  assert.equal(said.state, 'same, 1 of 1 functions reached');
  assert.ok(said.done.includes('1 values given to the browser'), said.done.join());
  assert.match(said.notes.join(), /stand-in.*1 functions that it leaves, hands over or gives back were called/s);
  const other = await call('check_readable', { script, code: 'document.title = 3;' });
  assert.equal(other.state, 'different');
  assert.equal(other.first_difference.first.text, 'document.title = 2');
  assert.match(other.first_difference.first.source, /^untrusted/);
  const alone = await call('check_readable', { script, code: 'document.title = 2;', only_script: true });
  assert.equal(alone.state, 'same only in what was compared, 0 of 1 functions reached');
  assert.deepEqual(alone.not_compared, ['Variables at the top, because no other script uses them']);
  const put = await call('check_readable', { script, code: 'document.title = 2; window.kept = 1;', only_script: true });
  assert.equal(put.state, 'different', 'what is put on window has a name that stays');
  await assert.rejects(call('check_readable', { script, calls: ['add(4'] }), /JavaScript expressions/);
  await assert.rejects(call('check_readable', { script: 'nothing' }), /RECORDING:SCRIPT/);
});

// Each script with how many of its functions begin, and how many it has.
const REACHED = {
  'function f() {} function g() { return () => 1; } document.a = f(g());': [3, 3],
  '(function () { function a() {} function b() {} document.a = 1; })();': [1, 3],
  '(() => { const a = (x) => ({ x }), b = () => (1, 2); document.a = a(b()).x; })();': [3, 3],
  "(function () { 'use strict'; document.a = this === undefined; })();": [1, 1],
  'class A { constructor() { this.a = 1; } get b() { return 2; } static c() {} } class B extends A { constructor() { super(); } } document.a = new B().b;':
    [4, 4],
  '(function () { async function a() { await 1; document.a = 1; } function* b() { yield 1; } a(); b(); })();': [2, 3],
  'setTimeout(function () { document.a = 1; });': [1, 1],
  '(function () { var c1$reached = 1; document.a = c1$reached; })();': [1, 1],
  'document.a = 1;': [0, 0],
};
test('counts the functions that begin, without another way through the script', { skip }, async () => {
  for (const [code, [ran, all]] of Object.entries(REACHED)) {
    const { state, reach } = await twins(code, code, { isCounted: true });
    assert.equal(state, 'same', code);
    assert.deepEqual(reach, { ran, all }, code);
  }
  const own = '(function f() { document.a = String(f).length; })();';
  const { state, reach } = await twins(own, own, { isCounted: true });
  assert.deepEqual([state, reach], ['same', undefined], 'the marks are in its text, so nothing is known');
});

test('says in its first line how much of the script ran', { skip }, async (t) => {
  const { call, file } = desk(t, { typed: true });
  const inner = Array.from({ length: 20 }, (_, n) => `function f${n}() { return ${n}; }`).join(' ');
  const code = `(function () { ${inner} document.a = f3(); })();`;
  const ask = (text, more) => call('check_readable', { script: file('a.js', text), code: text, ...more });
  const some = await ask(code, { code: code.replace('return 7;', 'return 8;') });
  assert.equal(some.state, 'same only where it ran, 2 of 21 functions reached');
  assert.equal(Object.keys(some)[0], 'state');
  assert.equal((await ask('document.a = 1;')).state, 'same, it has no functions');
  const own = await ask('(function f() { document.a = String(f).length; })();');
  assert.equal(own.state, 'same only where it ran, how many functions ran is not known');
  assert.match(own.notes.join(), /looks at its own text/);
  const endless = await ask('(function () { document.a = 1; for (;;); })(); function g() {}', { seconds: 1 });
  assert.equal(endless.state, 'undecided, 1 of 2 functions reached');
});

test('two scripts that show nothing', { skip }, async (t) => {
  const { call, file } = desk(t, { typed: true });
  assert.deepEqual(await linesOf('1;'), []);
  const said = await call('check_readable', {
    script: file('a.js', '(function () {})();'),
    code: '(function () { 2; })();',
  });
  assert.equal(said.state, 'same, but nothing that it did shows, 1 of 1 functions reached');
});

test('a script that looks at its own text is told apart from a clean-up that is wrong', { skip }, async (t) => {
  const own = (n, more = '') => `(function f() {${more} document.a = String(f).length; document.b = ${n}; })();`;
  const { state, why } = await twins(own(1), own(1, '\n\n'));
  assert.equal(state, 'undecided');
  assert.match(why, /^All 1 lines that differ also differ when the original is only printed anew/);
  const { call, file } = desk(t, { typed: true });
  const said = await call('check_readable', { script: file('a.js', own(1)), code: own(2, '\n\n') });
  assert.equal(said.state, 'different');
  assert.equal(said.first_difference.first.text, 'document.b = 1');
  assert.match(said.notes.join(), /1 lines were left out, because they also differ when the original is only printed/);
});
