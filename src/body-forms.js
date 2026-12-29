// A body in the forms somebody can read it in, and where in it the values stand that the page had read before.
import { layoutOf, linesAsTheyAre } from './code-layout.js';
import { isInside, step } from './field-way.js';
import { findField, jsonLayout } from './json-text.js';
import { explained } from './sources.js';
import { addressesOf } from './repeated.js';
import { decoded, isForm as isFormText, leaves } from './unwrap.js';

const WHOLE = 2_000_000; // Bytes of a text that are shown
const DUMPED = 65_536; // Bytes of anything else
const PICTURE = 8_000_000;
const HEAD = 64; // Bytes that say whether something can be a picture
const WRAPPED = / ?\([a-z0-9 ]+\)/i;
const at = (from, text) => (bytes) => [...text].every((letter, n) => bytes[from + n] === letter.charCodeAt(0));
// A text or a sound can begin with the same letters, so more than those has to fit.
const HEADERS_OF_BMP = [12, 40, 52, 56, 64, 108, 124]; // The size of its second header, at byte 14
const isBmp = (bytes) =>
  at(0, 'BM')(bytes) && HEADERS_OF_BMP.includes(bytes[14]) && bytes.subarray(15, 18).every((b) => b === 0);
const PICTURES = [
  ['image/png', at(0, '\x89PNG\r\n\x1a\n')],
  ['image/jpeg', at(0, '\xff\xd8\xff')],
  ['image/gif', (bytes) => at(0, 'GIF87a')(bytes) || at(0, 'GIF89a')(bytes)],
  ['image/webp', (bytes) => at(0, 'RIFF')(bytes) && at(8, 'WEBP')(bytes)],
  ['image/bmp', isBmp],
];
const NOTHING = { size: 0, starts: [], ends: [], kinds: [], spaces: [], mates: [], functions: [] };

const pictureIn = (bytes) => PICTURES.find(([, test]) => test(bytes))?.[0];
// The text of a body. Where it was cut may be the middle of a letter.
function textIn(bytes) {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, WHOLE), { stream: true });
    // eslint-disable-next-line no-control-regex
    return /[\0-\x08\x0e-\x1f]/.test(text) ? undefined : text;
  } catch {
    return undefined;
  }
}
const isForm = (text) => isFormText(text) && !/^[^=]*</.test(text); // Not a page

// Which forms a body has, the best first.
export function formsOf(bytes, type = '') {
  // The first bytes of a picture are no text, but a text can begin with the letters of one.
  if (pictureIn(bytes) && textIn(bytes.subarray(0, HEAD)) === undefined) return ['Picture', 'Hex'];
  const text = textIn(bytes);
  if (text === undefined || !text.trim()) return ['Hex'];
  const isWrapped = leaves(text).some((l) => (l.opened && l.at) || WRAPPED.test(l.at));
  const more = [...(isWrapped ? ['Decoded'] : []), 'Text', 'Hex'];
  const json = jsonLayout(text)?.tokens;
  // One bracket that is whole, not a line of several or the beginning of a cut one.
  if (json) return ['JSON', ...(json.mates[0] === json.size - 1 && json.size > 1 ? ['Tree'] : []), ...more];
  if (isForm(text)) return ['Form', ...more];
  if (/script/.test(type)) return ['Code', ...more];
  return isWrapped ? ['Decoded', 'Text', 'Hex'] : more;
}

function plainLines(text, wide) {
  const raw = linesAsTheyAre(text, NOTHING, wide);
  let n = 0;
  raw.number = Uint32Array.from(raw.indent, (indent) => (indent ? 0 : ++n));
  return { tokens: NOTHING, pretty: raw, raw, packed: false };
}

// holds: what src/flows.js found in the request: [{ from, name, field, how, sure }]. Gives those in this body, with
// the way to them inside it.
export const inBody = (holds = []) =>
  holds.flatMap((h) => {
    const field = h.field === 'body' ? '' : /^body (.*)$/s.exec(h.field)?.[1];
    return field === undefined ? [] : [{ ...h, field }];
  });

// events: all readings of a value, the first `main` of them being what explains it.
function told(value, events) {
  const { best, others } = explained(value, events);
  return { events: [...best, ...others], main: best.length };
}
// Whether a way leads to this field of a form, or into it.
function isIn(way, address) {
  const outside = way.split(WRAPPED)[0];
  return outside === step(address) || isInside(outside, step(address));
}
// Marks for the view of code: several readings can have the same place.
function marksIn(text, { tokens }, form, holds) {
  const sites = new Map();
  for (const h of holds) {
    const place = placeOf(text, tokens, form, h.field);
    if (!place) continue;
    if (!sites.has(place.at)) sites.set(place.at, { ...place, events: [] });
    sites.get(place.at).events.push(h);
  }
  const value = ({ at, end }) => text.slice(at, end).replace(/^"(.*)"$/s, '$1');
  return [...sites.values()].map((s) => ({ ...s, ...told(value(s), s.events) })).sort((a, b) => a.at - b.at);
}
function placeOf(text, tokens, form, field) {
  if (tokens.size) return findField(text, tokens, field);
  if (form !== 'Text') return undefined;
  const asJson = jsonLayout(text);
  if (asJson) return findField(text, asJson.tokens, field);
  if (!isForm(text)) return undefined;
  // Name and value as they were sent, with their percent signs.
  const pairs = text.split('&');
  const addresses = addressesOf(pairs.map((pair) => [...new URLSearchParams(pair).keys()][0]));
  let at = 0;
  for (const [n, pair] of pairs.entries()) {
    if (isIn(field, addresses[n])) return { at: at + pair.indexOf('=') + 1, end: at + pair.length };
    at += pair.length + 1;
  }
  return undefined;
}

const hexOf = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

// as: one of formsOf, wide: how many letters a line has room for. Gives { as, forms, size, cut } with what that form
// needs: { text, layout, sites }, { fields }, { hex } or { picture, bytes }.
export function bodyOf(bytes, { as, type, wide, holds = [] } = {}) {
  const forms = formsOf(bytes, type);
  const form = forms.includes(as) ? as : forms[0];
  const head = { as: form, forms, size: bytes.length };
  if (form === 'Hex') return { ...head, hex: hexOf(bytes.subarray(0, DUMPED)), cut: bytes.length > DUMPED };
  if (form === 'Picture')
    return { ...head, picture: pictureIn(bytes), bytes: bytes.slice(0, PICTURE), cut: bytes.length > PICTURE };
  const sent = textIn(bytes);
  const cut = bytes.length > WHOLE;
  const mine = inBody(holds);
  if (form === 'Form') {
    const fields = [...new URLSearchParams(sent)].map(([name, value]) => ({ name, value }));
    const addresses = addressesOf(fields.map((f) => f.name));
    for (const h of mine) {
      const field = fields.find((_, n) => isIn(h.field, addresses[n]));
      if (field) (field.events ??= []).push(h);
    }
    for (const field of fields) if (field.events) Object.assign(field, told(field.value, field.events));
    return { ...head, fields, cut };
  }
  const text = form === 'Decoded' ? textOfValue(decoded(sent)) : sent;
  const layout =
    (form !== 'Text' && form !== 'Code' && jsonLayout(text, wide)) ||
    (form === 'Code' ? layoutOf(text) : plainLines(text, wide));
  return { ...head, text, layout, sites: marksIn(text, layout, form, mine), cut };
}
const textOfValue = (value) => (typeof value === 'string' ? value : JSON.stringify(value));
