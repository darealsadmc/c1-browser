// The fields of a text that is sent, with the place of each value in it: JSON, a form, or an address.
// src/unwrap.js opens far more, but cannot say which characters of the whole a value came from. Names are the same
// there.
import { step, wayTo } from './field-way.js';
import { addressesOf } from './repeated.js';

const NUMBER = /-?\d+(\.\d+)?([eE][+-]?\d+)?/y;
const WORD = /true|false|null/y;
const TEXT = /"(?:[^"\\]|\\.)*"/y;
const DEEPEST = 100;

class Json {
  fields = []; // { path, from, to }: `path` has { name } for each layer, which can change until the object ends
  #at = 0;
  constructor(text) {
    this.text = text;
  }
  read() {
    this.#value([], 0);
    this.#space();
    if (this.#at !== this.text.length) throw new SyntaxError('More than one value');
    return this.fields.map(({ path, from, to }) => ({ name: wayTo(path.map((p) => p.name)), from, to }));
  }
  #space() {
    while (' \t\r\n'.includes(this.text[this.#at] ?? 'x')) this.#at++;
  }
  #is(char) {
    this.#space();
    if (this.text[this.#at] !== char) return false;
    this.#at++;
    return true;
  }
  #need(char) {
    if (!this.#is(char)) throw new SyntaxError(`${char} is missing`);
  }
  #match(pattern) {
    this.#space();
    pattern.lastIndex = this.#at;
    const [found] = pattern.exec(this.text) ?? [];
    if (found !== undefined) this.#at += found.length;
    return found;
  }
  #value(path, depth) {
    if (depth > DEEPEST) throw new SyntaxError('Too deep');
    if (this.#is('{'))
      return this.#entries('}', path, depth, () => {
        const key = JSON.parse(this.#match(TEXT) ?? '');
        this.#need(':');
        return key;
      });
    if (this.#is('[')) return this.#entries(']', path, depth, String);
    this.#space();
    const from = this.#at;
    const text = this.#match(TEXT);
    if (text !== undefined) return void this.fields.push({ path, from: from + 1, to: this.#at - 1 });
    if (this.#match(NUMBER) === undefined && this.#match(WORD) === undefined) throw new SyntaxError('Not a value');
    return void this.fields.push({ path, from, to: this.#at });
  }
  #entries(end, path, depth, nameOf) {
    if (this.#is(end)) return;
    const own = [];
    for (let n = 0; ; n++) {
      own.push({ name: nameOf(n) });
      this.#value([...path, own.at(-1)], depth + 1);
      if (this.#is(end)) break;
      this.#need(',');
    }
    for (const [n, name] of addressesOf(own.map((p) => p.name)).entries()) own[n].name = name;
  }
}

// The "=" at the end of base64 is not the sign behind a name.
const PADDED = /^[\w+/-]{10,}={1,2}$/;

function formOf(text) {
  if (PADDED.test(text) && text.length % 4 === 0) return null;
  if (!/^[^=&\s{}]{1,200}=[^&]*(&[^=&]{1,200}=[^&]*)*$/.test(text)) return null;
  let at = 0;
  const parts = text.split('&');
  const names = addressesOf(parts.map((part) => [...new URLSearchParams(part).keys()][0]));
  return parts.map((part, n) => {
    const from = at + part.indexOf('=') + 1;
    at += part.length + 1;
    return { name: step(names[n]), from, to: at - 1 };
  });
}

function addressOf(text) {
  const start = /^[^\s?{}[\]"=]*\?/.exec(text)?.[0].length;
  const fields = start && formOf(text.slice(start));
  return fields && fields.map((f) => ({ ...f, from: f.from + start, to: f.to + start }));
}

/**
 * [{ name, from, to }]: `from` and `to` are characters of the text. One field without a name when it has no known
 * shape.
 */
export function placesOfFields(text) {
  try {
    return new Json(text).read();
  } catch {
    return addressOf(text) ?? formOf(text) ?? [{ name: '', from: 0, to: text.length }];
  }
}
