// How a constant of a VM is written: hashes are looked for by their unsigned number, sums read better with a sign.
import assert from 'node:assert/strict';
import test from 'node:test';
import { text } from '../src/formula.js';

const num = (v) => ['num', v];
const FNV = -2128831035;

test('a large negative constant is written unsigned where it stands alone or among bits', () => {
  assert.equal(text(num(FNV)), '0x811c9dc5 | 0');
  assert.equal(text(['^', ['var', 'a'], num(FNV)]), 'a ^ (0x811c9dc5 | 0)');
  assert.equal(text(['^', num(FNV), ['var', 'a']]), '(0x811c9dc5 | 0) ^ a');
  assert.equal(text(['imul', ['var', 'a'], num(FNV)]), 'Math.imul(a, 0x811c9dc5 | 0)');
  assert.equal(text(['+', ['|', ['var', 'a'], num(0)], num(-123456)]), '(a | 0) - 0x1e240');
  // `a` can be a text, which a minus sign would make a number of.
  assert.equal(text(['+', ['var', 'a'], num(-123456)]), 'a + (-123456)');
  assert.equal(text(['*', ['var', 'a'], num(-123456)]), 'a * (-123456)');
  assert.equal(text(num(-5)), '-5');
});

test('what is written gives the same number', () => {
  for (const f of [
    num(FNV),
    ['^', num(FNV), num(77)],
    ['>>>', num(FNV), num(3)],
    ['*', num(3), num(FNV)],
    ['<', num(FNV), num(1)],
  ]) {
    const [op, a, b] = f;
    const known = {
      num: () => a,
      '^': () => a[1] ^ b[1],
      '>>>': () => a[1] >>> b[1],
      '*': () => a[1] * b[1],
      '<': () => a[1] < b[1],
    };
    assert.equal(new Function(`return ${text(f)}`)(), known[op](), text(f));
  }
});

test('the rest of an object is a copy that does not read what is left out', () => {
  const rest = (...left) => text(['rest', ['var', 'x'], ...left.map((name) => ['num', name])], { variable: (n) => n });
  const seen = [];
  const hidden = Symbol('hidden');
  const x = {
    get a() {
      seen.push('a');
      return 1;
    },
    get b() {
      seen.push('b');
      return 2;
    },
    3: 4,
    5: 6,
    [hidden]: 7,
  };
  Object.defineProperty(x, 'none', { value: 8 }); // Not enumerable
  const give = (...left) => new Function('x', `return ${rest(...left)}`)(x);
  assert.deepEqual(give('a', 3), { b: 2, 5: 6, [hidden]: 7 });
  assert.deepEqual(seen, ['b']);
  assert.deepEqual(Object.keys(give()), ['3', '5', 'a', 'b']);
});
