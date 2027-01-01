// Built-in functions that change the registers of a VM. The VM writes down itself what is in them before each
// instruction, and what is told of a step is that or nothing. A later value is never told as the one of now.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { unrunVm, viewOf } from './analysis.js';
import { run, skip } from './hook.js';

const SIZE = 6;
// Two registers are filled, one is changed by the function under test, and later each one is read.
const PROGRAM = [
  ...[1, 0, 5, 1, 1, 8, 1, 4, 40],
  ...[2, 0, 1, 3, 1, 3, 7, 4, 4, 1, 9], // A round
  ...Array.from({ length: SIZE }, (_, n) => [2, 5, n]).flat(),
  ...[6, 5],
];
const vm = (change, { registers = `[${Array(SIZE).fill(0)}]`, before = '' } = {}) => `
  var C = [${PROGRAM}], seen = [], r = ${registers}, out;
  ${before}
  (function () {
    var p = 0, on = 1, n = 0, a, b;
    while (on) {
      seen.push([].concat(Array.from(r)).join());
      switch (C[p++]) {
        case 1: a = C[p++]; r[a] = C[p++]; break;
        case 2: a = C[p++]; b = C[p++]; r[a] = r[a] + r[b] | 0; break;
        case 3: a = C[p++]; ${change}; break;
        case 4: a = C[p++]; b = C[p++]; r[a] = r[a] - b; break;
        case 9: if (++n < 4) p = 9; break;
        case 6: out = r[C[p++]]; on = 0; break;
      }
    }
  })();
  seen.join(' ')`;

/** What `slot` held at step `n`, and all that was ever written there. `value` is a text, as C1 shows it. */
function valueAt(view, slot, n) {
  try {
    return view.value(slot, n);
  } catch (e) {
    if (!/^Nothing was seen at/.test(e.message)) throw e;
    return { value: '(not seen here)', history: [] };
  }
}
async function held(source) {
  const { result, recording } = await run(source, true, null, ['--steps']);
  // The test program does not write down the source, as a recording of the browser does.
  const records = [...recording.records, { kind: 'ScriptCompiled', fields: { source } }];
  const view = viewOf(await unrunVm(records));
  const rows = result.split(' ').map((row) => row.split(',').map((v) => (v === '' ? undefined : Number(v))));
  assert.equal(view.meta.steps, rows.length);
  // With push() and pop() on it the view takes the same list for a stack.
  const listAs = (role) => view.roles.find((r) => r.role === role);
  const name = (listAs('registers') ?? listAs('stack')).slot;
  const [wrong, unseen] = [[], []];
  let right = 0;
  rows.forEach((row, n) =>
    row.forEach((v, k) => {
      const { value, history } = valueAt(view, `${name}.${k}`, n);
      if (/^\(not seen/.test(value)) {
        // What an instruction wrote before anything read it was not seen earlier.
        const [first] = history;
        if (!first || first.by || first.outside || n > first.step) unseen.push([n, k]);
      } else if (value === String(v)) right++;
      else wrong.push(`step ${n}, register ${k}: ${value}, it was ${v}`);
    }),
  );
  return { view, name, rows, wrong, unseen, right };
}

const FOLLOWED = {
  copyWithin: 'r.copyWithin(3, 0, 1)',
  'copyWithin, from the end': 'r.copyWithin(-3, 0, 2)',
  'copyWithin over itself': 'r.copyWithin(1, 0)',
  fill: 'r.fill(p, 2, 4)',
  'fill, all of it': 'r.fill(b)',
  reverse: 'r.reverse(); r.reverse(); r.splice(3, 1, r[0])',
  sort: 'var k = r[4]; r[4] = 10; r.sort(); r[4] = k',
  splice: 'r.splice(2, 1, p, r[0]); r.splice(5, 1)',
  'shift and unshift': 'r.unshift(r.shift() + 1)',
  'through call()': 'Array.prototype.copyWithin.call(r, 3, 0, 1)',
  'through apply()': 'Array.prototype.copyWithin.apply(r, [3, 0, 1])',
  'through Reflect': 'Reflect.apply(Array.prototype.fill, r, [7, 3, 4])',
  'written before and behind it': 'r[3] = 1; r.copyWithin(2, 0, 1); r[2] = r[2] + 1',
};
for (const [name, change] of Object.entries(FOLLOWED))
  test(`what a built-in function wrote belongs to the history: ${name}`, { skip }, async () => {
    const { wrong, unseen, right } = await held(vm(change));
    assert.deepEqual(wrong, []);
    assert.deepEqual(unseen, []);
    assert.ok(right > 100);
  });

const TYPED = {
  copyWithin: 'r.copyWithin(3, 0, 1)',
  'a number that does not fit': 'r.fill(300 + p, 2, 4)',
  set: 'r.set([r[0], 400], 2)',
};
for (const [name, change] of Object.entries(TYPED))
  test(`the same for a typed array: ${name}`, { skip }, async () => {
    const { view, name: list, wrong } = await held(vm(change, { registers: `new Uint8Array(${SIZE})` }));
    assert.deepEqual(wrong, []);
    assert.ok(valueAt(view, `${list}.3`, 0).history.some((w) => w.by));
  });

const UNKNOWN = {
  'sorted by a function of the script': 'var k = r[4]; r[4] = 10; r.sort(function (x, y) { return y - x; }); r[4] = k',
  'given by another object': 'var k = r[4]; Object.assign(r, { 2: p, 3: r[0] }); r[4] = k',
  'a property that is defined': "Object.defineProperty(r, '3', { value: r[0] + p, writable: true })",
};
for (const [name, change] of Object.entries(UNKNOWN))
  test(`what nobody knows is not told: ${name}`, { skip }, async () => {
    const { view, name: list, wrong, unseen } = await held(vm(change));
    assert.deepEqual(wrong, []);
    assert.ok(unseen.length > 0);
    const [[n, k]] = unseen;
    const { value } = view.value(`${list}.${k}`, n);
    assert.match(value, /^\(not seen here, next (read|written) at step \d+: -?\d+\)$/);
    assert.ok(Number(/at step (\d+)/.exec(value)[1]) >= n);
    const { code, isCertain, why } = view.putBy(`${list}.${k}`, n);
    assert.equal(isCertain, false);
    assert.ok(code && why);
  });

test('a register that is copied into has a history, and who put it there is named', { skip }, async () => {
  const { view, name: list, rows } = await held(vm('r.copyWithin(3, 0, 1)'));
  const all = view.value(`${list}.3`, 0).history;
  assert.equal(all.length, 8);
  assert.deepEqual(
    all.map((w) => [w.by, w.value]),
    all.map((w) => ['copyWithin', String(rows[w.step + 1][3])]),
  );
  const { value, written_by: by } = view.value(`${list}.3`, all[1].step + 1);
  assert.deepEqual([value, by], [all[1].value, all[1].step]);
  assert.ok(view.wrote(all[0].step).some((w) => w.slot === `${list}.3`));
});

test('a list that changes while no instruction runs is told from the next one on', { skip }, async () => {
  const twice = vm('r[a] = 2').replace(/\}\)\(\);\s*seen/, '}; vm(); r.copyWithin(3, 0, 1); vm(); seen').replace('(function () {', 'function vm() {').replace('}; vm()', '} vm()'); // prettier-ignore
  const { wrong } = await held(twice);
  assert.deepEqual(wrong, []);
});

// Numbers that look random and are the same each time.
const dice = (seed) => (most) => {
  seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
  return Math.floor((seed / 2 ** 32) * most);
};
const at = (die) => die(9) - 3;
const value = (die) => ['p', 'r[0]', 'r[5]', `${die(99)}`][die(4)];
const CALLS = [
  (die) => `r.copyWithin(${at(die)}, ${at(die)}, ${at(die)})`,
  (die) => `r.fill(${value(die)}, ${at(die)}, ${at(die)})`,
  () => 'r.reverse()',
  () => 'r.sort()',
  () => 'r.sort(function (x, y) { return x - y; })',
  (die) => `r.splice(${at(die)}, 1, ${value(die)})`,
  () => `r.unshift(r.pop())`,
  () => `r.push(r.shift())`,
  (die) => `r[${die(6)}] = ${value(die)}`,
  (die) => `r[${die(6)}] = r[${die(6)}] + 1`,
  (die) => `Object.assign(r, { ${die(6)}: p })`,
];
// These make the list shorter or longer, or work from its end.
const RESIZE = [
  (die) => `r.splice(r.length - ${1 + die(4)}, ${die(4)}, ${value(die)})`,
  (die) => `r.splice(r.length - ${1 + die(4)}, ${die(4)})`,
  (die) => `r.splice(-${1 + die(3)}, 0, ${value(die)}, ${value(die)})`,
  (die) => `r.push(r.splice(-${1 + die(3)}, 1)[0])`,
  () => 'r.pop()',
  (die) => `r.length = ${die(7)}`,
  (die) => `r.push(${value(die)}, ${value(die)})`,
];
for (const [name, calls, seed] of [
  ['whatever is called one after another', CALLS, 5],
  ['whatever makes the list shorter or longer', [...CALLS, ...RESIZE], 6],
  ['whatever makes it so, in another order', [...CALLS, ...RESIZE], 9],
])
  test(`nothing wrong is told, ${name}`, { skip }, async () => {
    const die = dice(seed);
    let [seen, not] = [0, 0];
    for (let n = 0; n < 40; n++) {
      const change = Array.from({ length: 1 + die(4) }, () => calls[die(calls.length)](die)).join('; ');
      const { wrong, unseen, right } = await held(vm(change));
      assert.deepEqual(wrong, [], change);
      seen += right;
      not += unseen.length;
    }
    assert.ok(seen > 4000 && not < seen / 4, `${seen} told, ${not} not`);
  });
const SHORTER = [
  'r.pop()',
  'r.length = 4',
  'r.length = 0',
  'r.length = 1; r[3] = 7; r.splice(0, 1, r[1])',
  'r.fill(3); r.pop()',
];
for (const change of SHORTER)
  test(`an entry behind the end is gone from then on, and not before: ${change}`, { skip }, async () => {
    const { wrong } = await held(vm(change));
    assert.deepEqual(wrong, []);
  });
