// A body in the forms somebody can read it in, and where in it the values stand that the page had read before.
import { layoutOf, linesAsTheyAre } from './code-layout.js';
import { cssLayout } from './css-layout.js';
import { isInside, step } from './field-way.js';
import { fileOf } from './file-kind.js';
import { htmlLayout } from './html-layout.js';
import { findField, jsonLayout } from './json-text.js';
import { explained } from './sources.js';
import { addressesOf } from './repeated.js';
import { decoded, isForm as isFormText, leaves } from './unwrap.js';

const WHOLE = 2_000_000; // Bytes of a text that are shown
const DUMPED = 65_536; // Bytes of anything else
const FILE = 8_000_000; // Bytes of a picture, a font or a sound
const HEAD = 64; // Bytes that say whether something can be a picture
const WRAPPED = / ?\([a-z0-9 ]+\)/i;
const NOTHING = { size: 0, starts: [], ends: [], kinds: [], spaces: [], mates: [], functions: [] };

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

/** What src/file-kind.js says of a body, and `isText`. A text can begin with the letters of a file: `GIF89a=1`. */
export function fileIn(bytes, type) {
  const isText = !!bytes?.length && textIn(bytes.subarray(0, HEAD)) !== undefined;
  const file = fileOf(bytes, type);
  if (!isText || !file || file.format === 'PDF') return file;
  const other = file.format ? fileOf(bytes.subarray(1), type) : file; // Without its first letter it begins like nothing
  return other && { ...other, isText };
}
const FORM_OF = { image: 'Picture', font: 'Font', WASM: 'Sections' };
const formOfFile = (file) => (file?.isSound ? 'Sound' : file?.format && FORM_OF[file.kind]);

const isPage = (text, type) =>
  /html|xml/i.test(type) ? /<[a-z!?]/i.test(text) : /^\s*<(!doctype html|html)\b/i.test(text);

// Which forms a body has, the best first.
export function formsOf(bytes, type = '') {
  const own = formOfFile(fileIn(bytes));
  if (own) return [own, 'Hex'];
  const text = textIn(bytes);
  if (text === undefined || !text.trim()) return ['Hex'];
  const isWrapped = leaves(text).some((l) => (l.opened && l.at) || WRAPPED.test(l.at));
  const more = [...(isWrapped ? ['Decoded'] : []), 'Text', 'Hex'];
  const json = jsonLayout(text)?.tokens;
  // One bracket that is whole, not a line of several or the beginning of a cut one.
  if (json) return ['JSON', ...(json.mates[0] === json.size - 1 && json.size > 1 ? ['Tree'] : []), ...more];
  if (isForm(text)) return ['Form', ...more];
  if (/script|css/i.test(type) || isPage(text, type)) return ['Code', ...more];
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
// needs: { text, layout, sites }, { fields }, { hex } or { file, bytes } for a picture, a font, a sound and WASM.
export function bodyOf(bytes, { as, type, wide, holds = [] } = {}) {
  const forms = formsOf(bytes, type);
  const form = forms.includes(as) ? as : forms[0];
  const head = { as: form, forms, size: bytes.length };
  if (form === 'Hex') return { ...head, hex: hexOf(bytes.subarray(0, DUMPED)), cut: bytes.length > DUMPED };
  const file = fileIn(bytes);
  if (form === formOfFile(file)) return { ...head, file, bytes: bytes.slice(0, FILE), cut: bytes.length > FILE };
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
    (form === 'Code' ? codeLayout(text, type) : plainLines(text, wide));
  return { ...head, text, layout, sites: marksIn(text, layout, form, mine), cut };
}
const codeLayout = (text, type = '') => {
  if (/css/i.test(type)) return cssLayout(text);
  return isPage(text, type) ? htmlLayout(text) : layoutOf(text);
};
const textOfValue = (value) => (typeof value === 'string' ? value : JSON.stringify(value));
