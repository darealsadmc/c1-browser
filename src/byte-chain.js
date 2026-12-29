// A chain of steps that changes bytes, as a person writes it: `base64 | xor 5a | gunzip | json`. Every step takes bytes
// and gives bytes; what is a list or an object is given as JSON text. Runs in the C1 page as well.
import { digests } from './digests.js';
import { prettyJson } from './exact-json.js';
import { Buffer, unpackLater } from './platform.js';
import { fromBase64 } from './byte-text.js';
import { textOf } from './unwrap.js';

const STANDARD = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const bytesOf = (text) => new TextEncoder().encode(text);
const hexOf = (bytes) => Buffer.from(bytes).toString('hex');
const viewOf = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

function asText(bytes) {
  const text = textOf(bytes);
  if (text === undefined) throw new Error('This is no text');
  return text;
}

// ---- What stands behind a step
// `5a01` and `0x5a01` are bytes, everything in quotes is text.
function keyOf(word) {
  const [, text] = /^"([^]*)"$/.exec(word) ?? [];
  if (text !== undefined) return bytesOf(text);
  const hex = word.replace(/^0x/i, '');
  if (!/^(?:[\da-f]{2})+$/i.test(hex)) throw new Error('A key is bytes in hex, such as 5a01, or a "text"');
  return Uint8Array.from(hex.match(/../g), (pair) => Number.parseInt(pair, 16));
}
function wholeOf(word, name) {
  const n = Number(word);
  if (word === '' || !Number.isInteger(n)) throw new Error(`${name} has to be a whole number`);
  return n;
}
function alphabetOf(word) {
  const letters = word || STANDARD;
  if (letters.length !== 64 || new Set(letters).size !== 64) throw new Error('An alphabet has 64 different letters');
  return letters;
}

// ---- The steps
function fromAlphabet(bytes, word) {
  const text = asText(bytes).replace(/\s/g, '');
  const letters = alphabetOf(word);
  const plain = word ? [...text.replace(/=+$/, '')].map((c) => STANDARD[letters.indexOf(c)] ?? '!').join('') : text;
  const out = fromBase64(plain);
  if (!out) throw new Error('This is not base64 in that alphabet');
  return out;
}
function toAlphabet(bytes, word) {
  const letters = alphabetOf(word);
  const text = Buffer.from(bytes).toString('base64');
  return bytesOf(word ? [...text].map((c) => letters[STANDARD.indexOf(c)] ?? c).join('') : text);
}
function fromHex(bytes) {
  const text = asText(bytes).replace(/0x|[\s,:]/gi, '');
  if (!/^(?:[\da-f]{2})*$/i.test(text)) throw new Error('This is not hex');
  return Uint8Array.from(text.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));
}
function fromPercent(bytes) {
  try {
    return bytesOf(decodeURIComponent(asText(bytes).replaceAll('+', '%20')));
  } catch {
    throw new Error('A percent sign stands here without two digits');
  }
}
const toPercent = (bytes) => bytesOf(encodeURIComponent(asText(bytes)));
function fromNumbers(bytes) {
  const list = asText(bytes).match(/-?\d+/g)?.map(Number) ?? [];
  if (!list.length || list.some((n) => n < -128 || n > 255)) throw new Error('These are not numbers from -128 to 255');
  return Uint8Array.from(list);
}
function token(bytes) {
  const parts = asText(bytes).trim().split('.');
  const [header, payload] = parts.slice(0, 2).map((part) => textOf(fromBase64(part) ?? new Uint8Array()));
  if (parts.length !== 3 || !header?.startsWith('{')) throw new Error('This is no JWT');
  const read = (text) => {
    try {
      return prettyJson(text);
    } catch {
      return JSON.stringify(text ?? null);
    }
  };
  const signature = fromBase64(parts[2]);
  const all = `{"header":${read(header)},"payload":${read(payload)}`;
  return bytesOf(prettyJson(`${all}${signature ? `,"signature":"${hexOf(signature)}"` : ''}}`));
}
function laidOut(bytes) {
  try {
    return bytesOf(prettyJson(asText(bytes)));
  } catch {
    throw new Error('This is no JSON');
  }
}
async function unpacked(name, bytes) {
  const out = await unpackLater(name, bytes);
  if (!out) throw new Error(`This is not ${name}`);
  return out;
}
const mixed = (how) => (bytes, word) => {
  const key = keyOf(word);
  return bytes.map((b, n) => how(b, key[n % key.length]));
};
function slice(bytes, word) {
  const [from, to = `${bytes.length}`] = word.split(/\s+/);
  return bytes.slice(wholeOf(from, 'The beginning'), wholeOf(to, 'The end'));
}
function rc4(bytes, word) {
  const key = keyOf(word);
  const s = Uint8Array.from({ length: 256 }, (_, n) => n);
  const swap = (a, b) => ([s[a], s[b]] = [s[b], s[a]]);
  for (let i = 0, j = 0; i < 256; i++) {
    j = (j + s[i] + key[i % key.length]) & 255;
    swap(i, j);
  }
  let [i, j] = [0, 0];
  return bytes.map((b) => {
    i = (i + 1) & 255;
    j = (j + s[i]) & 255;
    swap(i, j);
    return b ^ s[(s[i] + s[j]) & 255];
  });
}
// Lists of numbers as typed arrays hold them. `be`: the highest byte first.
const NUMBERS = { u16: ['Uint16', 2], i16: ['Int16', 2], u32: ['Uint32', 4], i32: ['Int32', 4], f32: ['Float32', 4], f64: ['Float64', 8] }; // prettier-ignore
const listOf =
  ([type, size]) =>
  (bytes, word) => {
    if (word && word !== 'be') throw new Error('Only `be` can stand here: the highest byte first');
    if (!bytes.length || bytes.length % size)
      throw new Error(`${bytes.length} bytes are not a list of ${size} bytes each`);
    const view = viewOf(bytes);
    const all = Array.from({ length: bytes.length / size }, (_, n) => view[`get${type}`](n * size, word !== 'be'));
    return bytesOf(all.map((n) => (type === 'Float32' ? Number(n.toPrecision(9)) : n)).join('\n'));
  };
async function digest(bytes, word) {
  const all = new Map((await digests(bytes)).toReversed());
  const name = [...all.keys()].find((n) => n.toLowerCase().replace('-', '') === word.toLowerCase().replace('-', ''));
  if (!name) throw new Error(`One of ${[...all.keys()].toReversed().join(', ')}`);
  return bytesOf(all.get(name));
}
const wide = (order) => (bytes) => bytesOf(new TextDecoder(order).decode(bytes));

const LISTS = Object.fromEntries(
  Object.entries(NUMBERS).map(([name, how]) => [name, [listOf(how), `list of ${how[0]}, a line each`, '[be]']]),
);

// name -> [how, what it does, what stands behind it]
const STEPS = {
  base64: [fromAlphabet, 'base64 to bytes, both spellings', '[alphabet of 64 letters]'],
  'to-base64': [toAlphabet, 'bytes to base64', '[alphabet of 64 letters]'],
  hex: [fromHex, 'hex to bytes'],
  'to-hex': [(bytes) => bytesOf(hexOf(bytes)), 'bytes to hex'],
  percent: [fromPercent, 'percent signs to text, + to a space'],
  'to-percent': [toPercent, 'text with percent signs'],
  numbers: [fromNumbers, 'a list such as [104, 105] to bytes'],
  latin1: [(bytes) => Uint8Array.from(asText(bytes), (c) => c.charCodeAt(0)), 'one byte for each letter, as scripts keep bytes in strings'],
  utf16: [wide('utf-16le'), 'UTF-16 to text'],
  json: [laidOut, 'JSON laid out'],
  jwt: [token, 'header, payload and signature of a JWT'],
  gunzip: [(bytes) => unpacked('gzip', bytes), 'unpack gzip'],
  inflate: [(bytes) => unpacked('deflate', bytes), 'unpack deflate, with or without a head'],
  xor: [mixed((b, k) => b ^ k), 'XOR with a key that repeats', 'key'],
  add: [mixed((b, k) => (b + k) & 255), 'add a key that repeats', 'key'],
  sub: [mixed((b, k) => (b - k) & 255), 'subtract a key that repeats', 'key'],
  rc4: [rc4, 'RC4, the same in both directions', 'key'],
  reverse: [(bytes) => bytes.toReversed(), 'the last byte first'],
  slice: [slice, 'bytes from one place up to another; negative counts from the end', 'from [to]'],
...LISTS,
  digest: [digest, 'digest in hex', 'MD5, SHA-1, SHA-256, SHA-512, CRC-32 or FNV-1a'],
}; // prettier-ignore
export const STEP_LIST = Object.entries(STEPS).map(([name, [, about, takes = '']]) => ({ name, about, takes }));

/** Reads a chain: [{ name, word }]. A `|` in quotes belongs to the text. */
export function readChain(text) {
  const steps = text.match(/(?:"[^"]*"|[^|"]|")+/g) ?? [];
  return steps
    .map((step) => /^(\S+)\s*([^]*)$/.exec(step.trim()))
    .filter(Boolean)
    .map(([, name, word]) => ({ name, word: word.trim() }));
}
export const sayChain = (chain) => chain.map(({ name, word }) => [name, word].filter(Boolean).join(' ')).join(' | ');

/** Runs it: [{ name, word, bytes } or { name, word, error }], up to the first step that fails. */
export async function runChain(bytes, chain) {
  const out = [];
  let now = Uint8Array.from(bytes);
  for (const { name, word } of chain) {
    try {
      const [how, , takes] = Object.hasOwn(STEPS, name) ? STEPS[name] : [];
      if (!how) throw new Error('There is no such step');
      if (word && !takes) throw new Error('Nothing can stand behind this step');
      now = Uint8Array.from(await how(now, word));
      out.push({ name, word, bytes: now });
    } catch (e) {
      out.push({ name, word, error: e.message });
      break;
    }
  }
  return out;
}

const looks = {
  jwt: (text) => /^eyJ[\w-]+\.[\w-]+\.[\w-]*$/.test(text),
  json: (text) => /^\s*[[{]/.test(text) && !text.includes('\n  '),
  numbers: (text) => /^\s*\[?\s*(?:-?\d{1,3}\s*,\s*){3,}-?\d{1,3}\s*\]?\s*$/.test(text),
  hex: (text) => /^(?:0x)?(?:[\da-f]{2}[\s,:]?){4,}$/i.test(text),
  base64: (text) => /^[\w+/-]{8,}={0,2}$/.test(text),
  percent: (text) => /%[\da-f]{2}/i.test(text),
  latin1: (text) => /[\x80-\xff]/.test(text) && !/[^\0-\xff]/.test(text),
};
/** Steps that fit these bytes, tried, the likeliest first: [name]. */
export async function fittingSteps(bytes) {
  const text = textOf(bytes);
  const packed = { gunzip: bytes[0] === 0x1f && bytes[1] === 0x8b, inflate: (bytes[0] & 15) === 8 && ((bytes[0] << 8) | bytes[1]) % 31 === 0 }; // prettier-ignore
  const names = [
    ...Object.keys(packed).filter((name) => packed[name]),
    ...(text === undefined ? [] : Object.keys(looks).filter((name) => looks[name](text))),
  ];
  const fits = await Promise.all(names.map((name) => runChain(bytes, [{ name, word: '' }])));
  return names.filter((_, n) => !fits[n][0].error);
}
