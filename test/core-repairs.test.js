// Faults that only the Rust repairs, see core/src/repairs.rs: what the lift of it says about each of them.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { OpenTrace } from '../src/open-vm.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { answersOf, skip as noCore } from './built-core.js';
import { skip as noHook } from './hook.js';
import { KINDS } from './one-instruction.js';
import { liftOfCore } from './lift-of-core.js';

const skip = noHook || noCore;

const scriptOf = ([made, gives], x) => `(function (x) {
  const make = (v) => [v, 5];
  const c = [0, 12, 1, 2, 0, 12, 3, 1, 1, 2, 0, 12, 3], a = ${made};
  let p = 0, h = 0, k = 3;
  while (p < c.length)
    switch (c[p++]) {
      case 0: h = h * 3 + ${gives}; ${gives.includes('p++') ? '' : 'p++;'} break;
      case 1: k = k * 3 + 1; break;
      case 2: h = h * 7 + k; break;
      case 3: h += x; break;
    }
  return h;
})(${x})`;
async function runOf(script) {
  const [records] = await traceOf(script);
  const lifted = liftOfCore(records);
  assert.ok(lifted?.runs, `no VM: ${JSON.stringify(lifted)}`);
  return { lifted, run: lifted.runs[0] };
}
const JOINED = "a.join('+').length";

// #621: lists that hold an input before the VM begins. What a call makes of them is another value for another input.
const WITH_INPUT = {
  'a literal': '[x, 5]',
  'a list in it': '[[x], 5]',
  'push()': '[]; a.push(5, x)',
  'its entries': '[]; a[0] = x; a[1] = 5',
  'a function of the script': 'make(x)',
  'a typed array': 'new Uint8Array([x, 5])',
  'a typed array that set() filled': 'new Uint8Array(2); a.set([x, 5])',
  'a typed array that fill() filled': 'new Float64Array(2).fill(x)',
  'a typed array with the same bytes as another': 'new Uint8Array(4); new Uint32Array(a.buffer)[0] = x',
  'an entry that an input picks': '[0, 0, 0, 0, 0, 0, 0]; a[x] = 1',
  'a copy by slice()': '[x, 5].slice()',
  'Array.from()': 'Array.from([x, 5])',
  'Array.of()': 'Array.of(x, 5)',
  'new Array()': 'new Array(x, 5)',
  'a list with ...': '[...[x, 5]]',
  'unshift()': '[5]; a.unshift(x)',
  'Object.assign()': 'Object.assign([], [x, 5])',
  'map() with an input': '[1, 5].map((v) => v * x)',
  'filter() with an input': '[1, 5, 7].filter((v) => v > x)',
  'names that an input is in': "Object.keys({ ['k' + x]: 1 })",
  'a Set': 'new Set([x, 5])',
  'a function in a function': '((v) => [...make(v)])(x)',
  'a function that fills it': '[]; const fill = (v) => a.push(v); fill(4); fill(x)',
  'a function of this moment': 'make(Date.now() % 9)',
  'a function and a write behind it': 'make(4); a[0] = x',
  'a loop': '[]; for (let i = 0; i < x; i++) a.push(7)',
  'a loop in a function': '((n) => { const l = []; for (let i = 0; i < n; i++) l.push(i); return l; })(x)',
  'a branch': '[4]; if (x > 3) a.push(7)',
  'a function in a branch': '[4]; const add = () => a.push(7); if (x > 3) add()',
  'shift() in a branch': '[4, 5]; if (x > 3) a.shift()',
  'sort() in a branch': '[5, 4]; if (x > 3) a.sort()',
  'delete in a branch': '[4, 5]; if (x > 3) delete a[1]',
  'its length': '[4, 5, 6, 7, 8, 9, 1]; a.length = x',
  'reverse() in a function that a branch calls': '[4, 5]; const turn = () => a.reverse(); if (x > 3) turn()',
  'reverse() in a loop that an input ends later':
    '[4, 5]; ((v) => { let m = v, i = 0; while (m > 3) { a.reverse(); if (i++ > 2) break; m = x; } })(4)',
  'reverse() behind an early end': '[4, 5]; ((v) => { if (v < 3) return; a.reverse(); })(x)',
  'push() behind an early end': '[4, 5]; ((v) => { if (v < 3) return; a.push(1); })(x)',
  'reverse() in a loop that an input can end':
    '[4, 5]; ((v) => { let m = v, i = 0; while (true) { if (m < 3) return; a.reverse(); if (i++ > 2) return; m = x; } })(4)',
  'a function behind an early end':
    '[4, 5]; const turn = () => a.reverse(); ((v) => { if (v < 3) return; turn(); })(x)',
  'sort() at some moments': '[5, 4]; if (Date.now() > 3) a.sort()',
  'a view that a function writes into again':
    'new Uint8Array(4); const w = new Uint16Array(a.buffer); w[0] = x; ((v) => { w[1] = v; })(4)',
  'a function that gives the input first': '((v) => [1, 2].map((w, i) => (i ? v : x)))(4)',
  'a generator': 'Array.from((function* () { yield 4; yield x; })())',
  arguments: '(function () { return [].slice.call(arguments); })(4, x)',
  'structuredClone()': 'structuredClone([[x]])[0].slice()',
};
const ASKED = { 'a Set': 'a.has(c[p++]) + 2' };
// The variable that an instruction calls a function of
const listIn = (lifted) => /\["call","(?:join|has)",\["var",("[^"]+")\]/.exec(JSON.stringify(lifted.steps))?.[1];
for (const [name, made] of Object.entries(WITH_INPUT))
  test(`a list made by ${name} with an input is none of the program`, { skip }, async () => {
    const { lifted, run } = await runOf(scriptOf([made, ASKED[name] ?? JOINED], 6));
    const list = listIn(lifted);
    assert.ok(list, 'no instruction asks for the list');
    assert.ok(run.unsaid.includes(list), `${list} is not among ${run.unsaid}`);
  });

const OF_CODE = [
  '[4, 5]',
  '[4, 5].map((v) => v + 1)',
  "'4,5'.split(',').map(Number)",
  "[...'ab'].map((v) => v.charCodeAt(0) ^ 3)",
  '[[1, 2], [3]][0].slice()',
  'Array.from({ length: 3 }, (_, n) => n * 2)',
  'new Uint8Array([4, 5].concat([6]))',
  'Object.freeze([4, 5])',
  "JSON.parse('[4, 5]')",
  'new Array(3).fill(1)',
  '[3, 1].sort((a, b) => a - b)',
  '[1, 2, 3].reverse()',
  '[4, 0, 5].filter(Boolean)',
  "Array.from('ab', (one) => one.charCodeAt(0))",
  '[...new Set([4, 5])]',
  // What a function of the script makes, which the script itself calls (#636)
  'make(4)',
  '((v) => [...make(v), 6])(4)',
  '((v) => Array.of(v, 5).slice())(4)',
  '((v) => { const l = [0, 0]; l[v] = v; return l; })(1)',
  '((k) => [1, 2].map((v) => v * k))(3)',
  '((n) => { const l = []; for (let i = 0; i < n; i++) l.push(i * n); return l; })(3)',
  '((v) => { const l = []; if (v > 3) l.push(1); return l; })(4)',
  '[]; const fill = (v) => a.push(v); fill(4)',
  '[]; for (let i = 0; i < 5; i++) a.push(7)',
  '[4, 5]; ((v) => { if (v < 3) return; a.reverse(); })(4)',
  '[4, 5]; ((v) => { if (v < 3) return; })(x); a.reverse()',
];
for (const made of OF_CODE)
  test(`${made} holds nothing but what the code says`, { skip }, async () => {
    const { run } = await runOf(scriptOf([made, JOINED], 6));
    assert.deepEqual(run.unsaid, []);
  });

// An input is beside it, and not in it.
const BESIDE = ['[[4, 5], [x]].slice()[0]', '[[4, 5], x].concat()[0]', '[4, 5].map([...new Set([Math.abs])][0])'];
for (const made of BESIDE)
  test(`${made} is a list of the program`, { skip }, async () => {
    const { lifted, run } = await runOf(scriptOf([made, JOINED], 6));
    const list = listIn(lifted);
    assert.ok(list, 'no instruction asks for the list');
    assert.ok(!run.unsaid.includes(list), `${list} is among ${run.unsaid}`);
  });

// #624: what a program reads in the variable, which a template made of an input
const saidOf = async (made) => {
  const { lifted, run } = await runOf(scriptOf([made, 'a'], 6));
  const [, name] = /\["var","f\d+\.r\d+"\],\["num",3\]\],\["var",("[^"]+")\]/.exec(JSON.stringify(lifted.steps));
  return ['said', 'constants'].filter((list) => run[list].includes(name));
};
for (const made of ['`${x}`', '`a${x}b`', '-`${x}`', '`${x}`.length', 'Number(`${x}`)'])
  test(`${made} is not said by the code`, { skip }, async () => assert.deepEqual(await saidOf(made), []));
for (const made of ['`${6}`', '-`${6}`', '`a${6}b`.length'])
  test(`${made} is said by the code`, { skip }, async () => assert.ok((await saidOf(made)).includes('said')));

// #637: an entry of a list that the language made, if an input is in it
const ENTRIES = [
  '[x].slice()[0]',
  'Array.from([x])[0]',
  '[x].map((v) => v)[0]',
  '[1].map((v) => v * x)[0]',
  '[[x]].map((v) => v.slice())[0][0]',
  '[5, 6].filter((v) => v > x - 1)[0]',
  '[...[x]][0]',
  '[x].concat([3])[0]',
  '[[x]].flat()[0]',
  'Object.keys({ [x]: 1 })[0]',
  'Object.values({ a: x })[0]',
  'Object.entries({ a: x })[0][1]',
  '[[7]].map((l) => { ((v) => { if (x > 3) l[0] = v; })(4); return l; })[0][0]',
  '((l) => { l[0] = x; ((v) => { l[1] = v; })(4); return l[0]; })([7, 8])',
];
for (const made of ENTRIES)
  test(`${made} is not said by the code`, { skip }, async () => assert.deepEqual(await saidOf(made), []));
const WRITTEN_BEHIND = '((l) => { l[0] = 4; return l[0]; })([x, 5].slice())';
for (const made of [
  '[4].slice()[0]',
  '[3, 4].map((v) => v * 2)[1]',
  'Object.entries({ a: 5 })[0][1]',
  '[4, 5][1]',
  '[((v) => v)(4)][0]',
  WRITTEN_BEHIND,
])
  test(`${made} is a constant of the program`, { skip }, async () =>
    assert.deepEqual(await saidOf(made), ['said', 'constants']),
  );

// #623: `a[0] = x; h += Array.from(a)[0]` in one instruction. The copy is made behind the write.
const copies = {
  'Array.from(a)': ['call', 'from', ['var', 's2.Array'], ['var', 'a']],
  'Uint8Array.from(a)': ['call', 'from', ['var', 's2.Uint8Array'], ['var', 'a']],
  'a.slice()': ['call', 'slice', ['var', 'a']],
};
for (const [name, copy] of Object.entries(copies))
  test(`${name} stands behind what was written into the list`, { skip: noCore }, () => {
    const write = [
      ['cell', ['var', 'a'], ['num', 0]],
      ['var', 'x'],
    ];
    const read = [
      ['var', 'h'],
      ['+', ['var', 'h'], ['cell', copy, ['num', 0]]],
    ];
    const line = { entry: 0, functions: [], effects: [write, read] };
    const [{ order }] = answersOf('flow', [line]);
    assert.deepEqual(order, [write, read]);
  });

// Which entries the list has hangs on the input, so the program has to get the list. A number in its place would be
// right for the recorded input only.
for (const [change, then] of [
  ['a[0] = 7', [7, 5]],
  ['a.length = 1', [4]],
  ['a[2] = 9', [4, 5, 9]],
])
  test(`a program is right for the input that ends a function before ${change}`, { skip }, async () => {
    const made = `[4, 5]; ((v) => { if (v < 3) return; ${change}; })(x)`;
    const script = (x) => scriptOf([made, "+a.join('')"], x);
    const [records] = await traceOf(script(6));
    const { code, params } = (await new OpenTrace(records).choose({ runScript: resultOf })).code(1);
    for (const [x, list] of [
      [6, then],
      [2, [4, 5]],
    ]) {
      const args = params.map(({ value }) => (value.startsWith('<') ? list : value === '6' ? x : Number(value)));
      const really = runInNewContext(script(x));
      assert.ok(really > 0);
      assert.equal(runInNewContext(`(${code})(...${JSON.stringify(args)})`), really, code);
    }
  });

// What a function of the language left in a list before the VM began. The trace shows that it was called and no more.
// The list, what happens to it for one of the inputs only, and what an instruction asks for.
const TEXT = "+a.join('')";
const LEFT = [
  ['[4, 5]', 'a.reverse()', TEXT],
  ['[x, 5]', 'a.reverse()', TEXT],
  ['[5, 4]', 'a.sort()', TEXT],
  ['[4, 5]', 'a.shift()', TEXT],
  ['[4, 5]', 'a.unshift(3)', TEXT],
  ['[4, 5, 6]', 'a.splice(1, 1)', TEXT],
  ['[4, 5]', 'a.fill(8)', TEXT],
  ['[[4, 5], 3]', 'a[0].reverse()', "+a.flat().join('')"],
  ['[4, 5]', 'a.push(1)', TEXT],
  ['[4, 5]', 'a.pop()', TEXT],
  ['[4, 5]', 'a.length = 1', TEXT],
  ['[4, 5]', 'a.splice(0, 1)', 'a.length'],
  ['[4, 5]', 'a.push(1)', 'a.length'],
  ['[4, 5]', 'a.pop()', 'a.length'],
  ['[4, 5]', 'a.length = x', 'a.length'],
  ['[4, 5]', 'a[2] = 1', 'a.length'],
  // The instruction changes it as well.
  ['[4, 5]', 'a.reverse()', "+a.reverse().join('')"],
  ['[4, 5]', 'a.pop()', '(a[a.length] = 7, a.length)'],
];
const ONLY_THEN = {
  'in a branch': (change) => `if (x > 3) ${change}`,
  'behind an early end': (change) => `((v) => { if (v < 3) return; ${change}; })(x)`,
};
for (const [list, change, gives] of LEFT)
  for (const [where, then] of Object.entries(ONLY_THEN))
    test(`${gives} of ${list} is right for another input: ${change} ${where}`, { skip }, async () => {
      const made = `${list}; ${then(change)}`;
      const script = (x) => scriptOf([made, gives], x);
      const [records] = await traceOf(script(6));
      const { code, params } = (await new OpenTrace(records).choose({ runScript: resultOf })).code(1);
      for (const x of [6, 2]) {
        const own = runInNewContext(`((x) => { const a = ${made}; return a; })(${x})`);
        const args = params.map(({ value }) => (value.startsWith('<') ? own : value === '6' ? x : Number(value)));
        const really = runInNewContext(script(x));
        assert.ok(really > 0);
        assert.equal(runInNewContext(`(${code})(...${JSON.stringify(args)})`), really, code);
      }
    });

// #632: a handler made the function that reads `all.length`. `r` is a variable of the program.
test('a variable that a made function reads is one place of the VM', { skip }, async () => {
  const body = 'const box = { all: r }; r[t] = x.map((one) => box.all.length + one);';
  const [records] = await traceOf(`${KINDS.handlers(body, '')}([5, 12, 7, 30], 6, 11)`);
  const { places } = liftOfCore(records).held;
  const keys = places.map(([key]) => key.replace(/^\d+:/, ''));
  assert.deepEqual([...new Set(keys)], keys);
  const scopes = places.map(([, name]) => name).filter((name) => /^[cs]\d/.test(name));
  assert.deepEqual(
    scopes.filter((name) => name.startsWith('c')),
    [],
  );
  assert.ok(scopes.includes('s1.3'), `${scopes}`);
});
