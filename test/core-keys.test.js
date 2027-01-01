// What is known of keys and addresses in formulas: whether two are always the same place, never, or nothing can say so.
// Junk code asks such questions, and only an answer that holds for every value counts, not one that was always seen.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomFrom } from '../bench/blind/random.js';
import { num, text } from '../src/formula.js';
import { saysOf, skip } from './built-core.js';
import { sameAsStored } from './stored.js';
import { told } from './told-programs.js';

const COUNT = 1500;
const SEED = 7;
const asked = (f, a, b) => ({ f: told(f), a: told(a), b: told(b) });

function maker(next) {
  const of = (list) => list[next(list.length)];
  const VARIABLES = [
    ['var', 'x'],
    ['var', 'y'],
    ['cell', ['var', 'x'], num(1)],
  ];
  const NUMBERS = [0, 1, 2, 3, 4, 5, 7, 8, 16, 0.5, -1, -0, 65536, NaN];
  // Something about a value below a mask, such as `(m * m + m) % 2`
  const about = (masked, depth) => {
    if (!depth) return next(3) ? masked : num(of(NUMBERS));
    const part = () => about(masked, depth - 1);
    return next(8)
      ? [of(['+', '*', '-', '%', '^', '|', '&', '>>>']), part(), part()]
      : [of(['neg', 'not', '!']), part()];
  };
  const question = () => {
    const mask = num(of([1, 3, 6, 7, 15, 254, 255, 1023, 2.5, -1, 70000]));
    const inner = next(3) ? of(VARIABLES) : ['*', of(VARIABLES), ['+', ['var', 'y'], num(3)]];
    const masked = next(2) ? ['&', inner, mask] : ['&', mask, inner];
    const side = next(12) ? about(masked, 1 + next(3)) : of([['op', 1], ['here', 0], ['var', 'y'], ['pc', 2]]); // prettier-ignore
    const other = next(3) ? num(of([0, 1, 2, 3, 255, 256, -1])) : about(masked, 1);
    const f = [of(['===', '!==', '==', '<', '>=', '>']), side, other];
    return next(6) ? f : ['!', f];
  };
  const key = () => {
    let f = of([...VARIABLES, ['pc', 3], ['pc', 0], num(of([...NUMBERS, '7', '04', 'a', undefined]))]);
    for (let left = next(5); left; left--) {
      const by = next(9) ? num(of(NUMBERS)) : num(of(['1', '12', 'b']));
      const kind = next(3) ? '+' : of(['-', '*', '<<', '/', '|', 'number', 'text']);
      f = kind === 'number' || kind === 'text' ? [kind, f] : next(5) ? [kind, f, by] : [kind, by, f];
    }
    return f;
  };
  // Two keys are mostly near each other.
  const keys = () => {
    const a = key();
    const near = [a, ['+', a, num(of([0, 1, 2]))], a[0] === '+' ? [a[0], a[1], num(of([1, 2, 3, 12]))] : key()];
    return [a, next(3) ? of(near) : key()];
  };
  return () => {
    const [a, b] = keys();
    return { f: question(), a, b };
  };
}

test('random keys and addresses are told apart as they were', { skip }, () => {
  const all = Array.from({ length: COUNT }, maker(randomFrom(SEED).below));
  const answers = saysOf(
    'keys',
    all.map(({ f, a, b }) => asked(f, a, b)),
  );
  for (const answer of ['true', 'false', 'null'])
    for (const k of [0, 1]) assert.ok(answers.some((line) => line.split(' ')[k] === answer), `${answer} at ${k}`); // prettier-ignore
  sameAsStored(
    'keys',
    all.map(({ f, a, b }) => asked(f, a, b)),
    answers,
  );
});

// ---- Small questions with answers that a person can work out
const ANSWERS = { true: true, false: false, null: null };
const sayOf = (f, a, b) => saysOf('keys', [asked(f, a, b)])[0].split(' ');
const alwaysSays = (f) => ANSWERS[sayOf(f, num(0), num(0))[0]];
const areSame = (a, b) => ANSWERS[sayOf(num(0), a, b)[1]];
// Behind what is known of the first key stands its text and then the question, and a text can have spaces.
const askPlace = (a, b) => sayOf(num(0), a, b).slice(5).join(' ').slice(text(a).length + 1); // prettier-ignore

const v = ['var', 'v'];
const masked = (a, mask) => ['&', a, num(mask)];
const x = masked(['*', ['^', v, num(23)], num(31)], 65535);
const isEven = (f) => ['===', ['%', f, num(2)], num(0)];

test('an answer is known only if it holds for every value', { skip }, () => {
  assert.equal(alwaysSays(isEven(['+', ['*', x, x], x])), true);
  assert.equal(alwaysSays(['===', ['%', ['+', ['*', x, x], x], num(2)], num(1)]), false);
  assert.equal(alwaysSays(['>', x, num(65535)]), false);
  // One value of 65,536 says otherwise.
  assert.equal(alwaysSays(['===', x, num(65535)]), null);
  assert.equal(alwaysSays(['>', x, num(0)]), null);
  // Only what the mask lets through is tried: an even mask gives even numbers.
  assert.equal(alwaysSays(isEven(masked(v, 254))), true);
  assert.equal(alwaysSays(isEven(masked(v, 255))), null);
});

test('nothing is said about a value without bounds, or about two of them', { skip }, () => {
  assert.equal(alwaysSays(isEven(['+', ['*', v, v], v])), null);
  assert.equal(alwaysSays(['===', masked(v, 1), ['var', 'w']]), null);
  assert.equal(alwaysSays(['>=', masked(v, 7), masked(['var', 'w'], 0)]), null);
  assert.equal(alwaysSays(num(1)), null);
});

test('two keys behind one value are apart for a number and for a text, or nothing is said', { skip }, () => {
  const plus = (f, ...more) => more.reduce((sum, n) => ['+', sum, num(n)], f);
  assert.equal(areSame(plus(v, 2, 1), plus(v, 2, 1)), true);
  assert.equal(areSame(plus(v, 2, 1), plus(v, 2, 4, 2)), false);
  assert.equal(areSame(v, plus(v, 1)), false);
  // 3 and 3 for a number, "21" and "3" for a text.
  assert.equal(areSame(plus(v, 2, 1), plus(v, 3)), null);
  // 3 and 12 for a number, "12" and "12" for a text.
  assert.equal(areSame(plus(v, 1, 2), plus(v, 12)), null);
  assert.equal(areSame(plus(v, 1), plus(['var', 'w'], 1)), null);
  assert.equal(areSame(num(4), num(4)), true);
  // What names a place is its text.
  assert.equal(areSame(num(4), num('4')), true);
  assert.equal(areSame(num(NaN), num(NaN)), true);
  assert.equal(areSame(num(-0), num(0)), true);
  assert.equal(areSame(num(4), num('04')), false);
  assert.equal(areSame(plus(v, 1), ['text', plus(v, 1)]), true);
});

test('a number and a text are asked for as names', { skip }, () => {
  assert.equal(askPlace(v, ['text', ['var', 'w']]), text(['===', ['text', v], ['text', ['var', 'w']]]));
  assert.equal(askPlace(num(4), ['+', num('4'), v]), text(['===', num('4'), ['+', num('4'), v]]));
  assert.equal(askPlace(v, num(4)), text(['===', v, num(4)]));
});
