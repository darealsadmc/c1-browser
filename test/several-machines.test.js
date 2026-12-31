// A VM that is an object with closures over its own scope, and that was made more than once. Its program uses parts of
// the other ones, so the scope of each is a copy. The loop of the interpreter began long before an instruction: nothing
// in the instruction says how its scope is found, and it is the same one all the time.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { peeled } from '../src/peel.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

// 1: set, 2: multiply, 3: add, 4: subtract, 5: go to an address unless it is 0, 6: xor and end, 7: the case
const C = [1, 6, 5, 7, 5, 1, 2, 1, 3, 3, 1, 2, 2, 6, 1, 3, 6, 3, 7, 6, 2, 4, 2, 4, 5, 2, 6, 6, 1, 6];
const IN_BITS = [];
for (let n = 0; n < C.length; n += 3)
  IN_BITS.push(C[n] | (C[n + 1] << 3) | ((C[n] === 5 ? C[n + 2] / 3 : C[n + 2]) << 8));
const NEXT = 'const next = () => { key = key * 5 + 1 & 15; return c[p++]; };';
const bodies = (own) => [
  '',
  'R[x] = R[y];',
  'R[x] = Math.imul(R[x], R[y]);',
  'R[x] = R[x] + R[y] + key | 0;',
  'R[x] = R[x] - R[y];',
  'if (R[x]) p = y;',
  'out = R[x] ^ R[y];',
  own,
];
const handlers = (own, last = '') =>
  `const H = [${bodies(own).map((body) => `() => { const x = next(), y = next(); ${body} ${last} }`)}];`;
const picks = (own, pick) => `const op = next(), x = next(), y = next(); ${pick(bodies(own))}`;
const goes = (loop) => `const go = () => { ${loop} return out; };`;
// Kinds of interpreters: how a handler is picked, and what leads from one instruction to the next
const KINDS = {
  'a list of functions': (own) => `${NEXT} ${handlers(own)} ${goes('while (out === undefined) H[next()]();')}`,
  'a switch': (own) => {
    const cases = (all) => `switch (op) { ${all.map((body, op) => `case ${op}: { ${body} break; }`).join(' ')} }`;
    return `${NEXT} ${goes(`while (out === undefined) { ${picks(own, cases)} }`)}`;
  },
  'a chain of questions': (own) => {
    const asked = (all) => all.map((body, op) => `if (op === ${op}) { ${body} }`).join(' else ');
    return `${NEXT} ${goes(`while (out === undefined) { ${picks(own, asked)} }`)}`;
  },
  'handlers that give the next position': (own) =>
    `${NEXT} ${handlers(own, 'return p;')} ${goes('for (let q = 0; out === undefined;) { p = q; q = H[next()](); }')}`,
  'positions that are thrown': (own) =>
    `${NEXT} ${handlers(own)} ${goes(`for (let q = 0; out === undefined;) {
      try { p = q; H[next()](); throw p; } catch (e) { q = e; } }`)}`,
  'operands in the bits of a number': (own) =>
    `${NEXT} const H = [${bodies(own).map((body) => `(x, y) => { ${body} }`)}];
    ${goes('while (out === undefined) { const w = next(); H[w & 7](w >> 3 & 31, w >> 8); }')}`,
};
const script = ({ start = 'return m.go();', own, kind = 'a list of functions' }) => `(function (a) {
  const peers = [];
  const machine = (c) => {
    let p = 0, key = 3, out;
    const R = [0, a, 4, 31, 1, 77, 0, 0];
    ${KINDS[kind](own)}
    peers.push({ next, look: () => key, turn: (k) => { key = key ^ k & 7; } });
    return { go, get v() { return go(); }, valueOf: go, out: () => out,
      [Symbol.iterator]: () => ({ next: () => ({ value: go(), done: false }) }) };
  };
  const m = machine([${kind.includes('bits') ? IN_BITS : C}]);
  machine([11, 12, 13, 14]); machine([21, 22, 23, 24, 25, 26, 27, 28]);
  ${start}
})`;
const OF_ANOTHER = 'R[x] = R[x] + peers[y].next() | 0;';
const RIGHT = {
  ...Object.fromEntries(Object.keys(KINDS).map((kind) => [`the interpreter has ${kind}`, { kind, own: OF_ANOTHER }])),
  'a built-in function calls the loop': { start: '[0].forEach(m.go); return m.out();', own: OF_ANOTHER },
  'the loop runs for a getter': { start: 'return m.v;', own: OF_ANOTHER },
  'the loop runs for a number that is asked for': { start: 'return +m;', own: OF_ANOTHER },
  'the loop runs for an iterator': { start: 'const [q] = m; return q;', own: OF_ANOTHER },
  'the loop is bound': { start: 'const go = m.go.bind(null); return go();', own: OF_ANOTHER },
  'the program picks between the others': { own: 'R[x] = R[x] + peers[R[4] & 1].look() + peers[y].look() | 0;' },
};
// What must not be called right for an input that it is wrong for
const NEVER_WRONG = {
  'an input picks its own machine or another one': {
    own: 'R[x] = R[x] + peers[a % 3 === 2 ? 2 : 1].look() + peers[y].look() | 0;',
  },
  'an input is the number of the machine that is read': {
    own: 'R[x] = R[x] + peers[(a + 1 >>> 0) % 3].look() + peers[y].look() | 0;',
  },
  'an input is the number of the machine that is written': {
    own: 'peers[(a + 1 >>> 0) % 3].turn(5); R[x] = R[x] + key + peers[y].look() | 0;',
  },
  'a register is the number of the machine that is read': {
    own: 'R[x] = R[x] + (y === 1 ? peers[y].look() : peers[+(R[1] > 4e7)].look()) | 0;',
  },
  'a register is the number of the machine that is written': {
    own: `if (y === 1) R[x] = R[x] + peers[y].look() | 0;
      else { peers[+(R[1] > 4e7)].turn(5); peers[1].turn(1); R[x] = R[x] + key | 0; }`,
  },
  'an input always picked its own machine': { own: 'R[x] = R[x] + peers[a % 3 && 1].look() + peers[y].look() | 0;' },
  'an input picks which one is written': {
    own: 'peers[(a & 1) + 1].turn(R[x]); R[x] = R[x] + key + peers[1].look() + peers[0].look() | 0;',
  },
  'its own machine is written through the list': {
    own: 'peers[y - y].turn(R[x]); peers[y].turn(2); R[x] = R[x] + key | 0;',
  },
};
const OTHERS = [0, 1, 2, 9, 77, 1000, -5, 123456789];

function answer(made, x) {
  const other = (v) => (v === 41 ? x : v);
  const initial = made.initial.copy();
  for (const [place, v] of initial.cells) initial.cells.set(place, other(v));
  const { lines, call } = peeled({
    ...made,
    params: made.params.map((p) => ({ ...p, value: other(p.value) })),
    initial,
  });
  return vm.runInNewContext(`${lines.join('\n')}\n${call}`);
}
async function read(form) {
  const source = script(form);
  const choice = await chooseVm((await traceOf(`${source}(41)`))[0], resultOf);
  assert.ok(choice.chosen);
  const { lifted, explained } = choice.chosen;
  return {
    reading: readingOf(choice),
    explained,
    made: decompile(lifted, explained),
    own: vm.runInThisContext(source),
  };
}

for (const [name, form] of Object.entries(RIGHT))
  test(name, { skip }, async () => {
    const { reading, explained, made, own } = await read(form);
    assert.equal(reading.state, 'checked', `${reading.why}\n${made.code}`);
    assert.equal(explained.score.explained, explained.score.opcodes);
    for (const x of OTHERS) assert.equal(answer(made, x), own(x), made.code);
  });
for (const [name, form] of Object.entries(NEVER_WRONG))
  test(name, { skip }, async () => {
    const { reading, made, own } = await read(form);
    if (reading.state === 'differs' || reading.state === 'open') return;
    for (const x of OTHERS) {
      let is;
      try {
        is = answer(made, x);
      } catch {
        continue; // It says that nobody recorded this way
      }
      assert.equal(is, own(x), `${reading.state} for ${x}\n${made.code}`);
    }
  });
test('it says so when it takes for granted that the interpreter itself is picked', { skip }, async () => {
  const { reading } = await read(NEVER_WRONG['its own machine is written through the list']);
  assert.equal(reading.state, 'assumed');
  assert.match(reading.assumed.join(), /the interpreter itself out of several/);
});
