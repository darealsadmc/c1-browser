// Variables that have the name of something built in: what is put into the code must not mean them, and what is assumed
// about the built-in one must not be said of them. Each program runs before and after, in a context of its own.
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { deobfuscate } from '../src/deobfuscate.js';
import { machineryOf } from '../src/machinery.js';
import { parse, scopesOf } from '../src/scopes.js';
import { BROWSER, LANGUAGE } from '../src/standard.js';

const VALUES = ['undefined', 'NaN', 'Infinity'];
const NAMES = [...VALUES, ...LANGUAGE, ...['window', 'self', 'atob', 'btoa', 'document', 'navigator', 'fetch']];
assert.ok(['window', 'self', 'atob', 'btoa', 'document', 'navigator', 'fetch'].every((n) => BROWSER.has(n)));

function resultOf(code) {
  const out = [];
  const context = vm.createContext({ window: 'the window', self: 'the window', out });
  try {
    vm.runInContext(code, context); // No loop in any of them, so no end by the clock
  } catch (e) {
    out.push(`threw ${e.name}`);
  }
  // Read out here: in there the script may have replaced what is needed for it.
  return out
    .map((v) => (Object.is(v, -0) ? '-0' : `${typeof v} ${typeof v === 'function' ? '' : String(v)}`))
    .join(' | ');
}
async function sameAfter(source) {
  const { code } = await deobfuscate(source);
  assert.equal(resultOf(code), resultOf(source), `${source}\n-- became --\n${code}`);
  return code;
}

// Everything that is worked out to one of the three values, with the shadowed name beside it.
const BODY = (name) => `
  out.push(void 0, 0 / 0, 1 / 0, -1 / 0, -(1 / 0), typeof void 0, void 'x', +'x', 5 % 0);
  out.push(${name} === void 0, typeof ${name});
  var parts = { a: void 0, b: 0 / 0, c: 1 / 0, same: function (x, y) { return x === y; } };
  out.push(parts.a, parts.b, parts.c, parts.same(${name}, void 0));
  if (void 0) { out.push('never'); } else { out.push('always'); }
  out.push(typeof ${name} === 'number' ? ${name} + 1 : 'no number');`;
const WAYS = {
  parameter: (n) => `(function (${n}) {${BODY(n)}})(7);`,
  'parameter nobody gives': (n) => `(function (a, ${n}) {${BODY(n)}})(7);`,
  'parameter with a default': (n) => `(function ({ x: ${n} } = { x: 7 }) {${BODY(n)}})();`,
  'arrow function': (n) => `((${n}) => {${BODY(n)}})(7);`,
  var: (n) => `(function () { var ${n} = 7;${BODY(n)}})();`,
  let: (n) => `(function () { { let ${n} = 7;${BODY(n)}} })();`,
  const: (n) => `(function () { const ${n} = 7;${BODY(n)}})();`,
  function: (n) => `(function () { function ${n}() {}${BODY(n)}})();`,
  'own name of a function': (n) => `(function ${n}() {${BODY(n)}})();`,
  class: (n) => `(function () { class ${n} {}${BODY(n)}})();`,
  'caught error': (n) => `(function () { try { throw 7; } catch (${n}) {${BODY(n)}} })();`,
  'variable of the function around it': (n) => `(function (${n}) { return function () {${BODY(n)}}; })(7)();`,
  'variable of the script': (n) => `var ${n} = 7;${BODY(n)}`,
  'code that eval can see': (n) => `(function (${n}) { eval('');${BODY(n)}})(7);`,
  'variable that eval makes': (n) => `(function () { eval('var ${n} = 7');${BODY(n)}})();`,
  with: (n) => `with ({ ${n}: 7 }) {${BODY(n)}}`,
};
for (const [way, make] of Object.entries(WAYS)) {
  test(`a built-in name used as ${way}`, async () => {
    const names = way === 'parameter' ? NAMES : [...VALUES, 'Math', 'String', 'Object', 'Function', 'window'];
    for (const name of names) await sameAfter(make(name));
  });
}

test('a name of the page that is put where a variable is called the same', async () => {
  for (const name of ['window', 'self', 'Math', 'undefined']) {
    const code = await sameAfter(`
      (function (page) {
        function inner(${name}) { out.push(typeof page.it, typeof ${name}); }
        inner(5);
      })({ get it() { return ${name}; } });`);
    assert.doesNotMatch(code, /get it/);
  }
});

test('Function and eval that the script made itself hold no packed script', async () => {
  const text = JSON.stringify(`out.push('ran');${'/* long enough */'.repeat(20)}`);
  const ways = [
    `function Function() { out.push('own'); return function () {}; } Function(${text})();`,
    `var eval = function (t) { out.push(t.length); }; eval(${text});`,
    `Function = function () { out.push('own'); return function () {}; }; Function(${text})();`,
    `eval = function (t) { out.push(t.length); }; eval(${text});`,
    `with ({ Function: function () { out.push('own'); return function () {}; } }) { Function(${text})(); }`,
  ];
  for (const source of ways) await sameAfter(source);
});

test('a variable of the script that the page keeps for itself is not looked through', async () => {
  // In a browser the first is the text "1,2" and the second stays the navigator.
  for (const name of ['name', 'navigator', 'undefined']) {
    const { code } = await deobfuscate(`var ${name} = [1, 2]; out.push(${name}[0]);`);
    assert.ok(code.includes(`${name}[0]`), code);
  }
  const { code } = await deobfuscate('var list = [1, 2]; out.push(list[0]);');
  assert.match(code, /out\.push\(1\)/);
});

test('code that changes something built in stays when the decoders go', () => {
  const source = (more) => `
    var list = ['b', 'a'];
    function decode(n) { return list[n]; }
    (function (l) { l.push(l.shift()); ${more} })(list);
    use('a');`;
  const restOf = (more) => {
    const text = source(more);
    return machineryOf(scopesOf(parse(text)), text, new Set(['decode'])).rest;
  };
  assert.doesNotMatch(restOf(''), /shift|decode|list/);
  assert.doesNotMatch(restOf('var o = {}; o.x = parseInt("1"); l[0] = l[0];'), /shift|decode|list/);
  const changes = ['window.flag = 1;', 'parseInt = l;', 'String.prototype.x = 1;', 'self["a" + 1]++;', 'delete Math.imul;', '[Array.x] = l;']; // prettier-ignore
  for (const more of changes) assert.ok(restOf(more).includes(more), more);
});
