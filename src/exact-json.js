// JSON as it was sent. JSON.parse rounds long numbers, writes 1.10 as 1.1, and of two members with one name it keeps
// the
// last. Here a number that JavaScript would write in another way stays as its digits, in an object of JSON.rawJSON(),
// and members with one name get addresses of their own (src/repeated.js).
import { endOfString } from './json-text.js';
import { addressed } from './repeated.js';

const BLANK = /[ \t\r\n]*/y;
const WORD = /[^\s,\]}]+/y;
const WORDS = { true: true, false: false, null: null };

const numberOf = (digits) => (String(Number(digits)) === digits ? Number(digits) : JSON.rawJSON(digits));
/** The digits of a number that is kept as it was written, or nothing for any other value. */
export const digitsOf = (value) => (JSON.isRawJSON(value) ? value.rawJSON : undefined);

/** Like JSON.parse, and throws for the same texts. */
export function exactJson(text) {
  const plain = JSON.parse(text);
  if (plain === null || (typeof plain !== 'object' && typeof plain !== 'number')) return plain;
  let at = 0;
  const past = (pattern) => {
    pattern.lastIndex = at;
    const [found] = pattern.exec(text);
    at += found.length;
    return found;
  };
  const string = () => {
    const from = at;
    at = endOfString(text, at);
    const inside = text.slice(from + 1, at - 1);
    return inside.includes('\\') ? JSON.parse(text.slice(from, at)) : inside;
  };
  const open = []; // { names, values }: what is around, `names` only for an object. No recursion: it can be very deep
  for (;;) {
    past(BLANK);
    const c = text[at];
    let value;
    if (c === '{' || c === '[') {
      at++;
      open.push({ names: c === '{' ? [] : null, values: [] });
    } else if (c === '}' || c === ']') {
      at++;
      const { names, values } = open.pop();
      value = names ? addressed(names.map((name, n) => [name, values[n]])) : values;
    } else if (c === ',') {
      at++;
      continue;
    } else if (c === '"') {
      value = string();
      const top = open.at(-1);
      if (top.names?.length === top.values.length) {
        top.names.push(value);
        past(BLANK);
        at++; // The colon
        continue;
      }
    } else {
      const word = past(WORD);
      value = Object.hasOwn(WORDS, word) ? WORDS[word] : numberOf(word);
    }
    if (value === undefined) continue; // Something was opened
    if (!open.length) return value;
    open.at(-1).values.push(value);
  }
}
