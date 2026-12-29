// JSON as it was sent. JSON.parse rounds long numbers, writes 1.10 as 1.1, and of two members with one name it keeps
// the last. Here a number that JavaScript would write in another way stays as its digits, in an object of
// JSON.rawJSON(), and members with one name get addresses of their own (src/repeated.js).
//
// JSON.parse is ten times faster, so it does the work wherever it lost nothing.
import { endOfString, jsonTokens } from './json-text.js';
import { addressed } from './repeated.js';

const WORD = /[^\s,\]}]+/y;
const WORDS = { true: true, false: false, null: null };

const numberOf = (digits) => (String(Number(digits)) === digits ? Number(digits) : JSON.rawJSON(digits));
/** The digits of a number that is kept as it was written, or nothing for any other value. */
export const digitsOf = (value) => (JSON.isRawJSON(value) ? value.rawJSON : undefined);

// A fault of V8 14.6, the one of Node 26.7: JSON.parse can give a member whose name is written with an escape the name
// of another one, also of one in a text that it read before. Other names are always right.
const ESCAPED_NAME = /\\(?:.[^"\\]*)"\s*:/s;

// Whether JSON.parse lost nothing: then its value is written as exactly this text. That also catches the fault.
function lostNothing(text, plain) {
  try {
    return JSON.stringify(plain) === text;
  } catch {
    return false; // Too deep for JSON.stringify
  }
}

/** Like JSON.parse, and throws for the same texts. */
export function exactJson(text) {
  const plain = JSON.parse(text);
  if (plain === null || (typeof plain !== 'object' && typeof plain !== 'number')) return plain;
  return lostNothing(text, plain) ? plain : readSlowly(text);
}
/**
 * What a script gets from JSON.parse: numbers are rounded, and the last member of a name wins. For following what a
 * script did. Where the data itself is shown, exactJson() is right.
 */
export function parsedJson(text) {
  const plain = JSON.parse(text);
  return !ESCAPED_NAME.test(text) || lostNothing(text, plain) ? plain : readSlowly(text, true);
}
// Letter by letter, for a text that JSON.parse has taken.
export function readSlowly(text, asScript = false) {
  let at = 0;
  const pastBlank = () => {
    while (text.charCodeAt(at) <= 32) at++;
  };
  const string = () => {
    const from = at;
    at = endOfString(text, at);
    const inside = text.slice(from + 1, at - 1);
    return inside.includes('\\') ? JSON.parse(text.slice(from, at)) : inside;
  };
  const word = () => {
    WORD.lastIndex = at;
    const [found] = WORD.exec(text);
    at += found.length;
    return Object.hasOwn(WORDS, found) ? WORDS[found] : asScript ? Number(found) : numberOf(found);
  };
  const open = []; // { names, values }: what is around, `names` only for an object. No recursion: it can be very deep
  for (;;) {
    pastBlank();
    const c = text[at];
    let value;
    if (c === '{' || c === '[') {
      at++;
      open.push({ names: c === '{' ? [] : null, values: [] });
      continue;
    }
    if (c === ',') {
      at++;
      continue;
    }
    if (c === '}' || c === ']') {
      at++;
      const { names, values } = open.pop();
      value = names ? objectOf(names, values, asScript) : values;
    } else if (c === '"') {
      value = string();
      const top = open.at(-1);
      if (top.names?.length === top.values.length) {
        top.names.push(value);
        pastBlank();
        at++; // The colon
        continue;
      }
    } else value = word();
    if (!open.length) return value;
    open.at(-1).values.push(value);
  }
}
function objectOf(names, values, asScript) {
  const all = names.map((name, n) => [name, values[n]]);
  if (asScript) return Object.fromEntries(all);
  const out = {};
  for (const [n, name] of names.entries()) {
    if (name === '__proto__' || Object.hasOwn(out, name)) return addressed(all);
    out[name] = values[n];
  }
  return out;
}

/** JSON as JSON.stringify(value, null, 2) lays it out, with the digits, names and order of the text. */
export function prettyJson(text) {
  JSON.parse(text); // Throws when it is none
  const { size, starts, ends, signs } = jsonTokens(text);
  let depth = 0;
  let out = '';
  const line = () => `\n${'  '.repeat(depth)}`;
  for (let n = 0; n < size; n++) {
    const token = text.slice(starts[n], ends[n]);
    const closes = signs[n] === '}' || signs[n] === ']';
    const isEmpty = closes && (signs[n - 1] === '{' || signs[n - 1] === '[');
    if (closes) depth--;
    if (closes && !isEmpty) out += line();
    else if (/^[{[,]$/.test(signs[n - 1]) && !isEmpty) out += line();
    out += token.includes('\\') ? JSON.stringify(JSON.parse(token)) : token;
    if (signs[n] === ':') out += ' ';
    if (signs[n] === '{' || signs[n] === '[') depth++;
  }
  return out;
}
