// The fields of a text that is sent, also inside base64, hex, percent signs, forms and JSON in each other, with the
// characters of the whole text that each value stands on. src/text-fields.js finds the fields of one layer. Names are
// written as src/unwrap.js writes them: `d (base64).screen.width`.
//
// Not opened: compressed bytes, JWTs, data addresses and base64 in the middle of other text.
import { bytesIn } from './byte-text.js';
import { Buffer } from './platform.js';
import { joined } from './field-way.js';
import { placesOfFields } from './text-fields.js';
import { formFields, layerOf, textOf } from './unwrap.js';

const DEEP = 8;
export const MOST = 5000; // Fields
const SHORTEST = 4; // Characters that can stand for something else

// A text whose characters stand on `places` of the whole: [{ from, to }], one for each.
const spread = (text) => Array.from({ length: text.length }, (_, n) => ({ from: n, to: n + 1 }));
const across = (places, from, to) => ({ from: places[from].from, to: places[to - 1].to });

// Bytes with the places they stand on, as text. Nothing when they are not one.
function textFrom(bytes, places) {
  const text = textOf(bytes);
  if (!text) return undefined;
  const out = [];
  let at = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  for (const char of text) {
    const size = Buffer.byteLength(char);
    const place = across(places, at, at + size);
    out.push(...Array(char.length).fill(place));
    at += size;
  }
  return { text, places: out };
}

// Without lines, 0x and spaces between: with them nobody can say by counting which character a byte stands on.
const CODED = {
  base64: { is: /^[\w+/-]+=*$/, from: (n) => Math.floor((n * 4) / 3), to: (n) => Math.ceil((n * 4) / 3) },
  hex: { is: /^[\da-f]+$/i, from: (n) => 2 * n, to: (n) => 2 * n },
};
function fromCoded({ text, places }, how) {
  const { is, from, to } = CODED[how] ?? {};
  if (!is?.test(text)) return undefined;
  const { bytes } = bytesIn(text);
  return textFrom(
    bytes,
    Array.from(bytes, (_, n) => across(places, from(n), to(n + 1))),
  );
}

// %41 and what stands beside it. `isForm`: a "+" is a space.
function unescaped({ text, places }, isForm) {
  const bytes = [];
  const stand = [];
  for (let n = 0; n < text.length;) {
    const [code] = /^%[\da-f]{2}/i.exec(text.slice(n, n + 3)) ?? [];
    const char = code ?? String.fromCodePoint(text.codePointAt(n));
    const made = code ? [parseInt(code.slice(1), 16)] : Buffer.from(isForm && char === '+' ? ' ' : char);
    const place = across(places, n, n + char.length);
    for (const byte of made) {
      bytes.push(byte);
      stand.push(place);
    }
    n += char.length;
  }
  return textFrom(Uint8Array.from(bytes), stand);
}

// The text between two quotes of JSON.
function unquoted({ text, places }) {
  if (!text.includes('\\')) return { text, places };
  const out = { text: '', places: [] };
  for (let n = 0; n < text.length;) {
    const [piece] = /^\\(?:u[\da-f]{4}|.)|^[^]/i.exec(text.slice(n, n + 6));
    out.text += piece.length > 1 ? JSON.parse(`"${piece}"`) : piece;
    out.places.push(across(places, n, n + piece.length));
    n += piece.length;
  }
  return out;
}

const cut = ({ text, places }, { from, to }) => ({ text: text.slice(from, to), places: places.slice(from, to) });

// The value of a field in a form or an address, as the page meant it.
function ofForm(part) {
  const meant = Object.values(formFields(`x=${part.text}`))[0] ?? '';
  return [true, false].map((isForm) => unescaped(part, isForm)).find((v) => v?.text === meant) ?? part;
}

// One layer: { fields: [{ name, layer, part, at, isPlain }] } or { inner, how }, or nothing. `isPlain`: a number or a
// word of
// JSON, which stands for nothing else.
function open(part) {
  const { text, places } = part;
  if (text.length < SHORTEST) return undefined;
  const how = layerOf(text);
  if (how === 'JSON' || how === 'form') {
    const isJson = how === 'JSON';
    const found = placesOfFields(text);
    if (!isJson && found.length === 1 && !found[0].name) return undefined;
    const fields = found.map(({ name, from, to }) => {
      const isText = isJson && text[from - 1] === '"' && text[to] === '"';
      const piece = cut(part, { from, to });
      const at = places[from]?.from ?? places.at(-1).to; // For a value of no length
      const layer = { text, from, to };
      return {
        name,
        layer,
        part: isText ? unquoted(piece) : isJson ? piece : ofForm(piece),
        at,
        isPlain: isJson && !isText,
      };
    });
    return { fields };
  }
  const inner = how === 'percent' ? unescaped(part, false) : fromCoded(part, how);
  return inner && { inner, how };
}

/**
 * [{ name, text, from, to, opened }]: `text` is the value as it reads, `from` and `to` the characters of the whole text
 * that it stands on. One that holds fields itself is `opened` and comes before them. `layer` has the place in the
 * innermost text around it that has fields, such as the JSON that became base64: { text, from, to }. `isCut` on the
 * list: there are more than MOST.
 */
export function deepFields(text) {
  const out = [];
  const put = (name, { text: value, places }, at = 0, layer = { text: value, from: 0, to: value.length }) => {
    const place = places.length ? across(places, 0, places.length) : { from: at, to: at };
    const field = { name, text: value, ...place, layer };
    out.push(field);
    return field;
  };
  const enter = (name, { fields, inner, how }, depth) => {
    if (inner) {
      const wrapped = `${name} (${how})`.trim();
      const inside = depth < DEEP && open(inner);
      if (inside) enter(wrapped, inside, depth + 1);
      else put(wrapped, inner);
      return;
    }
    for (const { name: own, part, at, layer, isPlain } of fields) {
      if (out.length >= MOST) {
        out.isCut = true;
        return;
      }
      const called = joined(name, own);
      const field = put(called, part, at, layer);
      const inside = !isPlain && depth < DEEP && open(part);
      if (!inside) continue;
      field.opened = true;
      enter(called, inside, depth + 1);
    }
  };
  const first = { text, places: spread(text) };
  const inside = open(first);
  if (inside) enter('', inside, 1);
  else put('', first);
  return out;
}
