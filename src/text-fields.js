// The fields of a text that is sent, with the place of each value in it: JSON, a form, or an address.
// src/unwrap.js opens far more, but cannot say which characters of the whole a value came from.

const NUMBER = /-?\d+(\.\d+)?([eE][+-]?\d+)?/y;
const WORD = /true|false|null/y;
const TEXT = /"(?:[^"\\]|\\.)*"/y;
const DEEPEST = 100;

class Json {
  fields = [];
  #at = 0;
  constructor(text) {
    this.text = text;
  }
  read() {
    this.#value('', 0);
    this.#space();
    if (this.#at !== this.text.length) throw new SyntaxError('More than one value');
    return this.fields;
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
  #value(name, depth) {
    if (depth > DEEPEST) throw new SyntaxError('Too deep');
    if (this.#is('{'))
      return this.#entries('}', depth, () => {
        const key = JSON.parse(this.#match(TEXT) ?? '');
        this.#need(':');
        return name ? `${name}.${key}` : key;
      });
    if (this.#is('[')) return this.#entries(']', depth, (n) => (name ? `${name}.${n}` : String(n)));
    this.#space();
    const from = this.#at;
    const text = this.#match(TEXT);
    if (text !== undefined) return void this.fields.push({ name, from: from + 1, to: this.#at - 1 });
    if (this.#match(NUMBER) === undefined && this.#match(WORD) === undefined) throw new SyntaxError('Not a value');
    return void this.fields.push({ name, from, to: this.#at });
  }
  #entries(end, depth, nameOf) {
    if (this.#is(end)) return;
    for (let n = 0; ; n++) {
      this.#value(nameOf(n), depth + 1);
      if (this.#is(end)) return;
      this.#need(',');
    }
  }
}

function formOf(text) {
  if (!/^[^=&\s{}]{1,200}=[^&]*(&[^=&]{1,200}=[^&]*)*$/.test(text)) return null;
  let at = 0;
  return text.split('&').map((part) => {
    const from = at + part.indexOf('=') + 1;
    at += part.length + 1;
    return { name: part.slice(0, part.indexOf('=')), from, to: at - 1 };
  });
}

function addressOf(text) {
  const start = /^[^\s?{}[\]"=]*\?/.exec(text)?.[0].length;
  const fields = start && formOf(text.slice(start));
  return fields && fields.map((f) => ({ ...f, from: f.from + start, to: f.to + start }));
}

/** [{ name, from, to }]: `from` and `to` are characters of the text. One field without a name when it has no known shape. */
export function placesOfFields(text) {
  try {
    return new Json(text).read();
  } catch {
    return addressOf(text) ?? formOf(text) ?? [{ name: '', from: 0, to: text.length }];
  }
}
