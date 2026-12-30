// Ordinary code that picks a piece of code by a number, beside small VMs that look much the same. What tells them apart
// is whether the pieces have to do with one another, see src/ordinary-picks.js.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const list = (length, make) => Array.from({ length }, (_, n) => make(n));

// Loaders: each module works on what the one before it left, and each is run once.
const loader = (n, run) => `(function (n) {
  var exports = {}, ids = [${list(n, (k) => (k * 7 + 3) % n)}], i = 0;
  var modules = ${JSON.stringify(list(n, (k) => `exports.v${k} = (exports.v${Math.max(0, k - 1)} || 1) * ${k + 2} + n;`))};
  while (i < ids.length) ${run}
  return exports.v${n - 1};
})(4)`;
const EVAL = 'eval(modules[ids[i++]]);';
const MAKE = 'new Function("exports", "n", modules[ids[i++]])(exports, n);';
// Module k loads the modules 2k + 1 and 2k + 2, by numbers of its text or of a list.
const linked = (n, load) => `(function (n) {
  var S = { v: n }, done = {}, D = ${JSON.stringify(list(n, (k) => [2 * k + 1, 2 * k + 2].filter((m) => m < n)))};
  var modules = ${JSON.stringify(list(n, (k) => `S.v = S.v * 3 + ${k} | 0; ${load(k, n)}`))};
  function require(k) { if (!done[k]) { done[k] = 1; new Function('require', 'S', 'D', modules[k])(require, S, D); } }
  require(0);
  return S.v;
})(4)`;

const TEXTS = [
  "'<b>' + o.name + '</b>'",
  "'<i>' + o.age + '</i>'",
  "'<p>' + o.name.length + '</p>'",
  "'<td>' + (o.age + 1) + '</td>'",
  "'<u>' + o.name.toUpperCase() + '</u>'",
];
const page = (body, { texts = TEXTS, before = '', rows = 30, end = 'out' } = {}) => `(function (n) {
  var T = ${JSON.stringify(texts)}, out = '', list = [];
  var rows = ${JSON.stringify(list(rows, (k) => ({ type: (k * 3 + (k >> 2)) % 5, name: `n${k}`, age: k * 7 })))};
  ${before}
  for (var i = 0; i < rows.length; i++) { var o = rows[i]; ${body} }
  return ${end};
})(4)`;
const looped = (t) => `var s = ''; for (var j = 0; j < 3; j++) s += ${t} + c.lang; return s;`;

const ORDINARY = {
  '5 modules, eval': loader(5, EVAL),
  '40 modules, eval': loader(40, EVAL),
  '200 modules, eval': loader(200, EVAL),
  '5 modules, new Function': loader(5, MAKE),
  '40 modules, new Function': loader(40, MAKE),
  '200 modules, new Function': loader(200, MAKE),
  'modules that load others by a number of their text': linked(40, (k, n) =>
    [2 * k + 1, 2 * k + 2].map((m) => (m < n ? `require(${m});` : '')).join(' '),
  ),
  'modules that load others by the numbers of a list': linked(
    40,
    (k) => `for (var j = 0; j < D[${k}].length; j++) require(D[${k}][j]);`,
  ),
  'modules that run again': `(function (n) {
    var exports = {}, ids = [${list(36, (k) => (k * 5) % 12)}], i = 0;
    var modules = ${JSON.stringify(list(12, (k) => `exports.m${k} = function (x) { return x * ${k + 2}; };`))};
    while (i < ids.length) ${EVAL}
    return exports.m3(n);
  })(4)`,
  'templates, eval': page('out += eval(T[o.type]);'),
  '9 rows': page('out += eval(T[o.type]);', { rows: 9 }),
  'templates, new Function': page('out += new Function("o", "return " + T[o.type])(o);'),
  'templates as functions': page('out += H[o.type](o);', {
    before: `var H = [${TEXTS.map((t) => `function (o) { return ${t}; }`)}];`,
  }),
  'templates that are kept': page(
    'var f = F[o.type] || (F[o.type] = new Function("o", "return " + T[o.type])); out += f(o);',
    { before: 'var F = {};' },
  ),
  'templates into a list': page('list.push(eval(T[o.type]));', { end: 'list.join()' }),
  'templates that write into the list': page('new Function("o", "list", T[o.type])(o, list);', {
    texts: TEXTS.map((t) => `list.push(${t});`),
    end: 'list.join()',
  }),
  'templates with a loop': page('out += new Function("o", "c", T[o.type])(o, c);', {
    texts: TEXTS.map(looped),
    before: 'var c = { lang: "en" };',
  }),
  'templates that call a function': page('out += eval(T[o.type]);', {
    texts: TEXTS.map((t) => t.replace('o.name', 'esc(o.name)').replace('o.age', 'esc(o.age)')),
    before: 'function esc(s) { return String(s).replace(/</g, "&lt;"); }',
  }),
  'one template that counts': page('out += eval(T[o.type]);', {
    texts: TEXTS.map((t, n) => (n === 1 ? `${t} + ++count` : t)),
    before: 'var count = 0;',
  }),
};
for (const [name, script] of Object.entries(ORDINARY))
  test(`is no VM: ${name}`, { skip }, async () => {
    const [records] = await traceOf(script);
    const choice = await chooseVm(records, resultOf);
    assert.equal(choice.chosen, null, readingOf(choice).why.join('; '));
  });

// Straight programs without a jump and without operands: only what the instructions leave behind makes them programs.
const STEPS = [0, 1, 2, 0, 2, 1, 3, 0, 1, 2, 2, 3];
const vm = (handlers, run, steps = STEPS, a = 'x') => `(function (x) {
  var P = [${steps}], H = [${handlers}], S = [x, 9], a = ${a};
  for (var i = 0; i < P.length; i++) ${run}
  return a;
})(4)`;
const VMS = {
  'a value that is handed on': vm(
    ['a + 3 | 0', 'a * 5 | 0', 'a ^ 77', 'a << 1'].map((f) => `function (a) { return ${f}; }`),
    'a = H[P[i]](a);',
  ),
  'the same as texts': vm(
    ['a + 3 | 0', 'a * 5 | 0', 'a ^ 77', 'a << 1'].map((f) => JSON.stringify(f)),
    'a = eval(H[P[i]]);',
  ),
  'a stack': vm(
    ['S.push(a)', 'S.push(7)', 'a = S.pop() + S.pop() | 0', 'a = Math.imul(S.pop(), S.pop())'].map(
      (f) => `function () { ${f}; }`,
    ),
    'H[P[i]]();',
    [0, 1, 2, 0, 1, 3, 0, 1, 2, 0, 2, 1, 3],
    5,
  ),
};
for (const [name, script] of Object.entries(VMS))
  test(`stays a VM: ${name}`, { skip }, async () => {
    const [records] = await traceOf(script);
    const { state, why } = readingOf(await chooseVm(records, resultOf));
    assert.equal(state, 'checked', why.join('; '));
  });
