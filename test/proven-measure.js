// Measures src/proven-text.js with random texts: how often they pass as readable, and from which length on they are
// noticed. Run by hand: node test/proven-measure.js. The limits in that file come from here.
import crypto from 'node:crypto';
import { judged } from '../src/proven-text.js';

const UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const LOWER = UPPER.toLowerCase();
const DIGITS = '0123456789';
const from = (first, count) => String.fromCharCode(...Array.from({ length: count }, (_, n) => first + n));
export const ALPHABETS = {
  few: { hex: `${DIGITS}abcdef`, 'four letters': 'ACGT' },
  letters: { 'a to z': LOWER, 'A to Z': UPPER, 'both cases': UPPER + LOWER },
  mixed: {
    base32: `${UPPER}234567`,
    base36: DIGITS + LOWER,
    base62: UPPER + LOWER + DIGITS,
    base64: `${UPPER}${LOWER}${DIGITS}+/`,
    base64url: `${UPPER}${LOWER}${DIGITS}-_`,
  },
  many: { base85: from(33, 85), 'all of ASCII': from(33, 94), 'bytes as letters': from(0, 256) },
};
export const written = (signs, length) => Array.from({ length }, () => signs[crypto.randomInt(signs.length)]).join('');
/** Of `times` random texts, in percent: { readable, unknown }. */
export function rates(signs, length, times) {
  const count = { readable: 0, unknown: 0 };
  for (let n = 0; n < times; n++) {
    const text = written(signs, length);
    const { is } = judged(text);
    if (is in count && !/^\d+$/.test(text)) count[is]++; // A plain number is no mistake
  }
  return { readable: (100 * count.readable) / times, unknown: (100 * count.unknown) / times };
}

if (process.argv[1]?.endsWith('proven-measure.js')) {
  const TIMES = 3000;
  for (const [kind, all] of Object.entries(ALPHABETS))
    for (const [name, signs] of Object.entries(all)) {
      const wrong = [4, 6, 8, 12, 16, 20, 24, 33, 41, 48, 80, 160].map((n) => rates(signs, n, TIMES).readable);
      let length = 24;
      while (length < 400 && rates(signs, length, TIMES).unknown < 99) length += 8;
      console.log(kind, name, 'noticed from', length, 'readable by mistake', wrong.map((r) => r.toFixed(1)).join(' '));
    }
}
