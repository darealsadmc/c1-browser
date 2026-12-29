// A program that moves its own handlers, where the input says which one. The program is right for an input or it stops,
// and what nobody follows is named.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { asm } from '../bench/input-choices.js';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { movedBy } from '../src/moved-handlers.js';
import { resultOf } from '../src/run-script.js';
import { Ref } from '../src/shadow.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const script = (handler, x) => `(function (x) {
  const c = ${JSON.stringify(asm('0 7 1 9 6 8 0 5 1 6 3 0 6 5'))};
  let p = 0, h = 77, on = true;
  const H = [() => { h = Math.imul(h, 31) + c[p++] | 0; }, () => { h = h ^ c[p++]; }, () => { p = c[p]; },
    () => { h = h + x[0] | 0; }, () => { h = h * 5 | 0; }, () => { on = false; }, () => { h = h * 3 | 0; },
    () => { h = h - c[p++] | 0; }, () => { ${handler}; }];
  while (on) H[c[p++]]();
  return h;
})(${JSON.stringify(x)})`;
const read = async (handler, x) => {
  const choice = await chooseVm((await traceOf(script(handler, x)))[0], resultOf);
  return { ...choice, reading: readingOf(choice) };
};
const run = (source) => (0, eval)(source); // Our own code, see above

const FOLLOWED = {
  'put into a place': 'H[x[1] & 1] = H[7]',
  'taken from a place': 'H[1] = H[x[1] + 6]',
  splice: 'H.splice(x[1] & 1, 1, H[7])',
  fill: 'H.fill(H[7], x[1] & 1, (x[1] & 1) + 1)',
  copyWithin: 'H.copyWithin(x[1] & 1, 7, 8)',
  'splice, that takes it from a place': 'H.splice(1, 1, H[x[1] + 6])',
};
for (const [name, handler] of Object.entries(FOLLOWED))
  test(`a moved handler is right or stops: ${name}`, { skip }, async () => {
    const { chosen, reading } = await read(handler, [2, 1]);
    assert.match(reading.state, /^(checked|fits)$/, JSON.stringify(reading));
    const { code, params } = decompile(chosen.lifted, chosen.explained);
    const made = new Function('stopped', `return ${code}`)((why) => {
      throw Object.assign(new Error(why), { isStop: true });
    });
    const said = [
      [2, 1],
      [9, 1],
      [-4, 1],
      [2, 0],
      [9, 2],
    ].map((x) => {
      const isInput = ({ f, value }) => f?.[0] === 'cell' && f[2][0] === 'num' && typeof value === 'number';
      const held = Array.from({ length: 9 }, () => () => {}); // The program may only move them
      const given = params.map((q) =>
        isInput(q) ? x[q.f[2][1]] : q.value?.what === 'Array' ? (q.value.about === '9' ? held : x) : q.value,
      );
      try {
        assert.equal(made(...given), run(script(handler, x)), `with ${x}\n${code}`);
        return 'right';
      } catch (error) {
        if (!error.isStop) throw error;
        return 'stops';
      }
    });
    assert.deepEqual(said.slice(0, 3), ['right', 'right', 'right'], code);
    assert.equal(said[3], 'stops', code);
  });

// The interpreter keeps its position, a rolling key and its result in a list that it hands to its loop. Handler 8 swaps
// two others, and which ones stands in the program behind the key, or in the input.
const swapping = (swap, x) => {
  const plain = asm('0 7 1 9 8 0 1 0 7 1 9 8 1 6 6 1 2 8 6 1 0 5 8 0 1 1 4 0 3 5');
  let key = 90;
  const code = plain.map((n) => {
    const hidden = n ^ key;
    key = (key * 5 + hidden) & 255;
    return hidden;
  });
  return `(function (x) {
  const c = ${JSON.stringify(code)};
  const next = (s) => { const b = c[s[0]++], v = b ^ s[1]; s[1] = (s[1] * 5 + b) & 255; return v; };
  const H = [(s) => { s[2] = Math.imul(s[2], 31) + next(s) | 0; }, (s) => { s[2] = s[2] ^ next(s); }, () => {},
    () => {}, () => {}, (s) => { s[3] = 0; }, (s) => { s[2] = s[2] * 3 + s[4] | 0; }, () => {},
    (s) => { let a = next(s), b = next(s); ${swap}; const h = H[a]; H[a] = H[b]; H[b] = h; }];
  const loop = (s) => { while (s[3]) H[next(s)](s); return s[2]; };
  return loop([0, 90, 77, 1, x[0], x[1]]);
})(${JSON.stringify(x)})`;
};
for (const [name, swap, isAsked] of [
  ['numbers of the program behind a key', '', false],
  ['a number of the input in the same list', 'a = (a + s[5]) % 9; b = (b + s[5]) % 9', true],
])
  test(`handlers are swapped by ${name}`, { skip }, async () => {
    const [x, other] = [[2, 9], [5, 9]]; // prettier-ignore
    const choice = await chooseVm((await traceOf(swapping(swap, x)))[0], resultOf);
    const { chosen } = choice;
    const { code, params } = decompile(chosen.lifted, chosen.explained);
    assert.equal(/===/.test(code), isAsked, code);
    const made = new Function('stopped', `return ${code}`)(() => {
      throw new Error('stops');
    });
    const say = ([a, b]) => made(...params.map(({ value }) => (value === x[0] ? a : value === x[1] ? b : value)));
    assert.equal(say(x), run(swapping(swap, x)), code);
    assert.equal(say(other), run(swapping(swap, other)), code);
    if (isAsked) assert.throws(() => say([2, 10]), /stops/, code);
  });

test('twenty places from the input at one instruction are twenty questions, and not a million', { skip }, async () => {
  const places = Array.from({ length: 20 }, (_, n) => 10 + ((n * 7) % 20));
  const source = (x) => `(function (x) {
  const c = ${JSON.stringify(asm('0 7 L: 1 4 6 L 5'))};
  let p = 0, h = 77, i = 0, on = true;
  const H = [() => { h = Math.imul(h, 31) + c[p++] | 0; }, () => { H[x[i++]] = H[7]; h = h * 3 | 0; }, () => {}, () => {},
    () => { h = h ^ i; }, () => { on = false; }, () => { if (i < 20) p = c[p]; else p++; }, () => { h = h - 1 | 0; }];
  while (on) H[c[p++]]();
  return h;
})(${JSON.stringify(x)})`;
  const choice = await chooseVm((await traceOf(source(places)))[0], resultOf);
  assert.match(readingOf(choice).state, /^(checked|fits)$/);
  const { code } = decompile(choice.chosen.lifted, choice.chosen.explained);
  assert.equal(code.match(/[!=]==/g).length, places.length, code);
});

test('a function that changes the list in an unknown way is named', { skip }, async () => {
  const { chosen, reading } = await read('Object.assign(H, { [x[1] & 1]: H[7] })', [2, 1]);
  assert.deepEqual(chosen.lifted.unfollowed, ['assign']);
  assert.doesNotMatch(reading.state, /^(checked|fits)$/);
  assert.match(
    reading.assumed.join(),
    /the handlers stand where they stood in the recording, and assign can move them/,
  );
});

test('a function that only reads the list is no change of it', { skip }, async () => {
  const { chosen, reading } = await read('h += H.indexOf(H[7])', [2, 1]);
  assert.deepEqual(chosen.lifted.unfollowed, []);
  assert.match(reading.state, /^(checked|fits)$/, JSON.stringify(reading));
});

test('what a method does to a list follows from the list and the arguments', () => {
  const [a, b, c] = ['a', 'b', 'c'].map((about, n) => new Ref(10 + n, 'function', about));
  const list = { v: new Ref(1, 'Array', '3') };
  const after = (name, args, length, held = [a, b, c]) =>
    movedBy({ name, args: [list, ...args.map((v) => ({ v }))] }, new Set([1]), (n) => held[n], length)?.[1];
  assert.deepEqual(after('splice', [0, 1], 2), [b, c]);
  assert.deepEqual(after('reverse', [], 3), [c, b, a]);
  assert.deepEqual(after('unshift', [c], 4), [c, a, b, c]);
  assert.equal(after('splice', [0, 1], 3), undefined, 'V8 says another length');
  assert.equal(after('fill', ['x'], 3), undefined, 'something that is no function');
  assert.equal(after('sort', [], 3), undefined);
  assert.equal(after('reverse', [], 3, [a, b]), undefined, 'an entry that nobody saw');
});
