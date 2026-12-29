// Where a space belongs between two tokens. Mostly a matter of taste; where two would grow together it is not.
import { BINARY, BRACE, CALL, JOINED, KIND, STATEMENT, TERNARY } from './tokens.js';

const [NEVER_BEFORE, NEVER_AFTER] = [new Set([',', ';', ')', ']']), new Set(['(', '[', '.', '?.', '...', '!', '~'])];
const NO_CALL_SPACE = new Set(['function', 'import']);
const isStep = (s) => s === '++' || s === '--';

export function spacesOf(text, { size, starts, ends, kinds, flags, braces }) {
  const out = new Uint8Array(size);
  const isSign = (n) => kinds[n] === KIND.sign;
  // Only signs and keywords are looked at by their text.
  const say = (n) => (isSign(n) || kinds[n] === KIND.keyword ? text.slice(starts[n], ends[n]) : '');
  const inTemplate = (n) => (flags[n] & JOINED && kinds[n] === KIND.template) || braces[n] === BRACE.template;

  // Behind a sign that stands before its value there is none, unless it would become another sign: -b, but - -b
  function behindSign(n, before, now) {
    const same = /^[+-]/.test(now) && now[0] === before.at(-1);
    return same || (isStep(before) && (!!(flags[n] & STATEMENT) || /^(in|instanceof)$/.test(now)));
  }
  function beforeSign(n, before, now) {
    if (NEVER_BEFORE.has(now) || now === ':') return false;
    if (isStep(now)) return isSign(n - 1) ? before !== ')' && before !== ']' : kinds[n - 1] === KIND.keyword;
    if (now === '(' || now === '[') return !(flags[n] & CALL) && !NO_CALL_SPACE.has(before) && before !== '*';
    return now !== '*' || (before !== 'function' && before !== 'yield');
  }
  function wants(n, before, now) {
    if (inTemplate(n) || braces[n - 1] === BRACE.template) return false;
    if (kinds[n - 1] === KIND.comment || kinds[n] === KIND.comment) return true;
    if (!isSign(n - 1) && !isSign(n)) return true;
    if (now === '.' || now === '?.') return kinds[n - 1] === KIND.number && starts[n] > ends[n - 1]; // 1 .toFixed()
    if (NEVER_AFTER.has(before) || (before === '{' && now === '}')) return false;
    if ((flags[n] | flags[n - 1]) & (BINARY | TERNARY)) return true;
    if (before === '+' || before === '-' || isStep(before)) return behindSign(n, before, now);
    return beforeSign(n, before, now);
  }
  let before = size ? say(0) : '';
  for (let n = 1; n < size; n++) {
    const now = say(n);
    if (wants(n, before, now)) out[n] = 1;
    before = now;
  }
  return out;
}
