// A handler can keep constants in a list or an object that its code spells out. A recording does not say what is in it,
// only what was read.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';
import { answer, KINDS, read, runs } from './one-instruction.js';

const PROGRAM = [1, 1, 0, 2, 0, 1, 1, 1, 3, 2, 0, 1, 3, 0, 4, 0, 60, 0, 5, 0];
const vm = (handler, x) => `(function (x) {
  const c = ${JSON.stringify(PROGRAM)}, r = [x, 0];
  let p = 0;
  const take = () => c[p++];
  const H = [null,
    ${handler},
    () => { const a = take(); r[a] = r[a] * 3 + Number(r[take()]); },
    () => { const a = take(); r[a] = r[a] ^ 5; },
    () => { const a = take(), most = take(), to = take(); if (r[a] < most) p = to; },
  ];
  while (c[p] !== 5) H[take()]();
  return r[c[p + 1]];
})(${JSON.stringify(x)})`;
const HANDLERS = {
  'a list': '() => { const a = take(); r[a] = [7, 21, undefined, true][take()]; }',
  'a list with something of its own': '() => { const a = take(); r[a] = [7, 21, r[0], true][take()]; }',
  'an object': '() => { const a = take(); r[a] = { a: 1, 0: 7, 3: true, b: 21 }[take()]; }',
  'a list in a variable': '() => { const a = take(), list = [7, 21, null, true], n = take(); r[a] = list[n]; }',
};
const recordOf = async (handler, x) => {
  const choice = await chooseVm((await traceOf(vm(handler, x)))[0], resultOf);
  assert.ok(choice.chosen, JSON.stringify(readingOf(choice)));
  const { code } = decompile(choice.chosen.lifted, choice.chosen.explained);
  return { reading: readingOf(choice), code, run: new Function('stopped', `return ${code}`)(assert.fail) };
};

for (const [name, handler] of Object.entries(HANDLERS)) {
  test(`constants in ${name} that the code spells out are read`, { skip }, async () => {
    const { reading, code, run } = await recordOf(handler, 2);
    assert.equal(reading.state, 'checked', JSON.stringify(reading));
    assert.doesNotMatch(code, /unexplained/);
    for (const x of [2, 9, -4]) assert.equal(run(x), (0, eval)(vm(handler, x)), code);
  });
}

test('an object that a handler makes with constants in it is known, also when it is handed on', { skip }, async () => {
  const c = [1, 0, 2, 1, 0, 3, 1, 4, 1, 0, 40, 0, 5, 0];
  const pair = (x) => `(function (x) {
    const c = ${JSON.stringify(c)}, r = [x, 0];
    let p = 0;
    const take = () => c[p++];
    const H = [null,
      () => { const a = take(); r[2] = { by: 3, own: r[a], more: [1, x] }; },
      () => { const a = take(), from = r[2]; take(); r[a] = from.own * from.by + from.more[0]; },
      () => { const a = take(); r[0] = r[a] + 5; },
      () => { const a = take(); take(); const most = take(), to = take(); if (r[a] < most) p = to; },
    ];
    while (c[p] !== 5) H[take()]();
    return r[c[p + 1]];
  })(${x})`;
  const choice = await chooseVm((await traceOf(pair(2)))[0], resultOf);
  assert.equal(choice.chosen?.state ?? readingOf(choice).state, 'checked', JSON.stringify(readingOf(choice)));
  const { code } = decompile(choice.chosen.lifted, choice.chosen.explained);
  const run = new Function('stopped', `return ${code}`)(assert.fail); // Our own code
  for (const x of [2, 9, 0.5]) assert.equal(run(x), (0, eval)(pair(x)), code);
});

const CHANGED = {
  'an entry that is no constant': '() => { const a = take(); r[a] = [7, r[0], 0, r[0]][take()]; }',
  'a list that is changed': '() => { const a = take(), l = [7, 21, 0, 1]; l[3] = r[0]; r[a] = l[take()]; }',
  'a list that goes somewhere else':
    '() => { const a = take(), l = [7, 21, 0, 1]; r[9] = l; r[a] = l[take()]; l[0]++; }',
};
for (const [name, handler] of Object.entries(CHANGED)) {
  test(`${name} is not taken for a constant`, { skip }, async () => {
    const { reading, code, run } = await recordOf(handler, 2);
    for (const x of [2, 9, -4]) {
      let said;
      try {
        said = run(x);
      } catch {
        continue; // It may stop, and say so
      }
      assert.equal(said, (0, eval)(vm(handler, x)), `${reading.state}\n${code}`);
    }
  });
}

// Behind the head of a loop only the register tells which list it is, and what was put into it was forgotten.
const RECORDED = [[5, 12, 7, 30], 6, 11];
const OTHERS = [
  [[1, 2, 3], 2, 0],
  [[4, 4, 1, 0, 2, 9], 0, 1],
  [[8], 7, 9],
  [[-3, 40, 6, 6], 12, 5],
  [[], 3, 1],
];
const STACK = [1, 0, 1, 1, 2, 1, 2, 3, 1, 0, 1, 2, 2, 3, 4];
const WITH_STACK = {
  ...KINDS,
  stack: (body) => `(function (a, b, d) {
  const c = [${STACK}], v = [a, b, d], r = []; let p = 0;
  while (true) {
    const o = c[p++];
    if (o === 1) r.push(v[c[p++]]);
    else if (o === 2) { const y = r.pop(), x = r.pop(), t = r.length; ${body} }
    else if (o === 3) { const y = r.pop(), x = r.pop(); r.push(String(x) + '|' + String(y)); }
    else return r.pop();
  }
})`,
};
const LOOPS = {
  'a list that got one more': 'const q = [y, x.length]; q.push(3); for (const v of x) q[0] = v; r[t] = q[1];',
  'a list that got one more, with its length':
    'const q = [y, x.length]; q.push(3); for (const v of x.slice()) q[0] = x[0] + v; r[t] = Math.max(q.length, q[1]);',
  'a list whose length was read': 'const q = [y, 2]; let n = q.length; for (const v of x) n += v; r[t] = q[0] + n;',
  'a list whose constants were read': 'const q = [1, y, 3]; let n = q[0]; for (const v of x) n += v; r[t] = q[1] * n;',
  'a list that was written to': 'const q = [4, 5]; q[1] = y; let n = q[0]; for (const v of x) n += v; r[t] = n + q[1];',
  'a list of constants that a loop reads as well':
    'const q = [4, 5, 6]; let n = q[1]; for (const v of x) n += q[v % 3]; r[t] = n;',
  'an object': 'const q = { a: 7, b: y }; let n = q.a; for (const v of x) n += v; r[t] = n + q.b;',
};
for (const [name, body] of Object.entries(LOOPS))
  for (const [kind, scriptOf] of Object.entries(WITH_STACK))
    test(`${name}, read before a loop and behind it, ${kind}`, { skip }, async () => {
      const source = scriptOf(body, '');
      const found = await read(source, RECORDED);
      assert.equal(found.state, 'checked', String(found.why));
      let right = 0;
      for (const inputs of [RECORDED, ...OTHERS])
        try {
          assert.equal(runs(found, inputs, RECORDED), answer(source, inputs), found.made.code);
          right++;
        } catch (e) {
          if (inputs === RECORDED || !/never went|never ran/.test(e.message)) throw e;
        }
      assert.ok(right > 3, `${right} right`);
    });
