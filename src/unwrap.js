// Takes apart what a site sends: JSON, forms, percent signs, base64, hex, JWTs, data addresses and compressed texts,
// also inside each other.
import { bytesIn, bytesOfNumbers, cutAtRuns, fromBase64 } from './byte-text.js';
import { digitsOf, exactJson } from './exact-json.js';
import { Buffer, unpackLater } from './platform.js';
import { judged, measured } from './proven-text.js';
import { chanceNumbers, fillBytes } from './random-numbers.js';
import { below } from './field-way.js';
import { addressed, SENT } from './repeated.js';

const DEEP = 8;
/** For whoever has to say what an answer of "nothing found" means. */
export const OPENED = `JSON, forms with and without parts, percent signs (also those of escape()), base64 and hex (also in lines, with 0x and between other text), lists of bytes, JWTs, data addresses, gzip and deflate, up to ${DEEP} layers deep`;
const SEALED = 32; // A shorter value is an ordinary number or name.
const NESTED = 60;
const DEEPEST = 1000;
const MOST = 5000;
const MOST_LATER = 100_000; // For whoever looks for something in there and can wait
const strict = new TextDecoder('utf-8', { fatal: true });

export function textOf(bytes) {
  try {
    const text = strict.decode(bytes);
    // eslint-disable-next-line no-control-regex
    return /[\0-\x08\x0e-\x1f]/.test(text) ? undefined : text;
  } catch {
    return undefined;
  }
}
// What btoa() makes of a text with letters such as ü, one byte each. Random bytes look like this in 1 of 650 cases
// when there are 10 of them, in 1 of 2,000 when there are 12, and hardly ever when there are 16.
const LEAST_LATIN = 8;
function latinOf(bytes) {
  if (bytes.length < LEAST_LATIN) return undefined;
  const text = Buffer.from(bytes).toString('latin1');
  if (!/^[\w\s.,:;!?'"()/@&=+\-À-ÖØ-öø-ÿ]+$/.test(text)) return undefined;
  const special = text.match(/[À-ÿ]/g)?.length ?? 0;
  // In a word, or a word of its own as the French "à".
  const isAlone = /(?<![a-zÀ-ÿ])[À-ÿ](?![a-zÀ-ÿ])(?<!(?:^|\s).(?=\s|$))/i.test(text);
  return special * 3 <= text.length && !isAlone ? text : undefined;
}
// escape() writes ü as %FC and я as %u044F. What it gave comes out the same when it is written once more, which other
// texts with a percent sign in them do not.
function unescaped(text) {
  if (!/%u[\dA-F]{4}|%[89A-F][\dA-F]/.test(text)) return undefined;
  const value = unescape(text);
  return escape(value) === text ? value : undefined;
}
const packingOf = ([a, b] = []) =>
  a === 0x1f && b === 0x8b ? 'gzip' : a === 0x78 && [0x01, 0x5e, 0x9c, 0xda].includes(b) ? 'deflate' : undefined;

function partsOf(text) {
  const [, boundary] = /^--([^\r\n]+)\r?\n/.exec(text) ?? [];
  if (!boundary) return undefined;
  const fields = [];
  for (const part of text.split(`--${boundary}`)) {
    const [, head, value] = /^\r?\n([^]*?)\r?\n\r?\n([^]*?)(?:\r?\n)?$/.exec(part) ?? [];
    const name = /name="([^"]*)"/.exec(head)?.[1];
    if (name !== undefined) fields.push([name, value]);
  }
  return fields.length ? { value: addressed(fields), how: 'form' } : undefined;
}
function tokenOf(text) {
  const parts = /^([\w-]{2,})\.([\w-]{2,})\.([\w-]*)$/
    .exec(text)
    ?.slice(1)
    .map((part) => textOf(fromBase64(part) ?? []));
  return parts?.[0]?.startsWith('{') ? { value: { header: parts[0], payload: parts[1] ?? '' }, how: 'JWT' } : undefined;
}
function addressOf(text) {
  const [, kind, data] = /^data:([^,]*),([^]*)$/i.exec(text) ?? [];
  if (data === undefined) return undefined;
  try {
    const plain = decodeURIComponent(data);
    const value = /;base64$/i.test(kind) ? textOf(fromBase64(plain) ?? []) : plain;
    return value ? { value, how: 'data address' } : undefined;
  } catch {
    return undefined;
  }
}

// A "+" in a form is a space. Sites that send base64 without encoding it mean the sign itself.
function meant(value, sent) {
  if (/\ufffd|%u[\dA-F]{4}/.test(value)) return unescaped(sent) ?? value;
  if (!sent.includes('+') || !value.includes(' ')) return value;
  let whole;
  try {
    whole = decodeURIComponent(sent);
  } catch {
    return value;
  }
  const coded = bytesIn(whole);
  if (coded?.how !== 'base64') return value;
  const isLong = whole.length >= SEALED && whole.length % 4 === 0 && isMixed(whole);
  return textOf(coded.bytes) || packingOf(coded.bytes) || isLong ? whole : value;
}
/** The fields of a form or of what stands behind the "?" of an address, by address: v[0] and v[1] for v=1&v=2. */
export function formFields(text) {
  const fields = [];
  for (const pair of text.split('&')) {
    const [[name, value] = []] = new URLSearchParams(pair);
    if (name === undefined) continue;
    fields.push([name, meant(value, pair.slice(pair.indexOf('=') + 1))]);
  }
  return addressed(fields);
}

// The base64 that ends with this "=" in the middle of a text.
function paddedAt(text, end) {
  if (end < 14 || !/^={1,2}[^\w+/%=&-]/.test(text.slice(end, end + 3))) return undefined;
  let begin = end;
  while (begin && /[\w+/-]/.test(text[begin - 1])) begin--;
  return end - begin < 14 ? undefined : text.slice(begin, text.startsWith('==', end) ? end + 2 : end + 1);
}

// Names can have brackets, ids[]=1&user[name]=ann. JSON was tried before. The "=" can also be the end of base64.
// Or of a data address, whose type can have one too: data:image/png;base64,iVBO=
const isAddress = (text) => /^data:(?:[\w.+-]+\/[\w.+-]+)?(?:;[^,]*)?,/i.test(text);
export const isForm = (text) => /^[^\s=&{"]+=[^\s]*$/.test(text) && !/^[\w+/-]+=+$/.test(text) && !isAddress(text);

// `packed` maps texts that hold something compressed to what was in them.
function open(text, packed) {
  if (/^\s*[[{"]/.test(text)) {
    try {
      return { value: exactJson(text), how: 'JSON' };
    } catch {}
  }
  const known = text.startsWith('data:') ? addressOf(text) : text.startsWith('--') ? partsOf(text) : tokenOf(text);
  if (known) return known;
  // The "=" can be the end of base64 and not the sign behind a name.
  const run = paddedAt(text, text.indexOf('='));
  const inside = run && between(text, packed);
  if (inside) return inside;
  if (run?.length >= SEALED && run.length % 4 === 0 && isMixed(run)) return undefined;
  if (isForm(text)) return { value: formFields(text), how: 'form' };
  if (/%[0-9a-f]{2}/i.test(text)) {
    try {
      return { value: decodeURIComponent(text), how: 'percent' };
    } catch {}
  }
  const plain = unescaped(text);
  if (plain) return { value: plain, how: 'percent' };
  const coded = bytesIn(text);
  return coded ? within(text, coded, packed) : between(text, packed);
}
// What bytes hold when they are a text or a compressed one. `key` is how they were written.
function within(key, { how, bytes }, packed) {
  const packing = packingOf(bytes);
  if (packing && packed) {
    if (!packed.has(key)) packed.set(key, { packing, bytes, packings: [] });
    const { inner, packings } = packed.get(key);
    if (inner !== undefined) return { value: inner, how: [how, ...packings].join(', ') };
  }
  const inner = textOf(bytes) ?? (how === 'base64' ? latinOf(bytes) : undefined);
  return inner ? { value: inner, how } : undefined;
}
// `v1.<base64>.end`: the text in its pieces, those that open opened. The letters before one can belong to its
// alphabet
// too, as in `id_<base64>`; then it does not open.
function between(text, packed) {
  const kinds = new Set();
  const value = cutAtRuns(text).map((piece) => {
    if (typeof piece === 'string') return piece;
    const coded = bytesIn(piece.run);
    const inside = coded && within(piece.run, coded, packed);
    if (inside) kinds.add(inside.how);
    return inside ? inside.value : piece.run;
  });
  return kinds.size ? { value: value.filter(Boolean), how: `${[...kinds].join(' and ')} inside` } : undefined;
}
// Long, in the letters of base64 or hex, and nothing we know how to open: encrypted, or packed by the page's own code.
// A digest is not: nothing is in it.
const DIGEST = /^(?:[\da-f]{32}|[\da-f]{40}|[\da-f]{64}|[\da-f]{128})$/i;
const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i; // A number and nothing more, though its letters are those of base64
const isMixed = (text) => /\d/.test(text) && /[a-z]/.test(text) && /[A-Z]/.test(text);
const isTelling = (text) => text.length >= SEALED && !DIGEST.test(text.replace(/^0x/i, '')) && !UUID.test(text);
// Looks packed, or is in the letters of base64 or hex and nothing we know how to open.
const isSealed = (text, found) =>
  found.is === 'unknown' ||
  found.unexplained > 0 ||
  (isTelling(text) && bytesIn(text) && /\d/.test(text) && /[a-z]/i.test(text));

const UNPACKED = new Set(['JSON', 'form', 'percent']); // Ways of writing that hide nothing
/** What the outermost layer of a text is: JSON, form, percent, base64... Nothing for a text that stands for itself. */
export const layerOf = (text) => open(text)?.how;

// Whether a body can be read as it is: `as` JSON or form, and `closed` are the fields whose values cannot.
export function readable(text) {
  const { as, closed } = stateOf(text);
  return as === 'JSON' || as === 'form' ? { as, closed } : undefined;
}
/**
 * What is known of a body: { state, as, closed, why, undecided, packed }.
 * - `state` is `readable` when every field was shown to be a text that a person can read, `packed` when some were
 *   packed in ways that C1 opened, `undecided` when one is too short to tell, or as long as a digest, and `unknown`
 *   when one looks packed and nobody knows how. A body with more values than are looked at is never `readable`: then
 *   `undecided` has { at: '', is: 'cut', looked_at }. Whole
 *   numbers that can be the words of a cipher are there as { at, is: 'numbers', numbers, bits }, and so is a list of
 *   random ones below 256 that lie as no cipher gives them.
 * - `as` is how the whole is written, if that is known.
 * - `why` has the numbers for each field that looks packed, `undecided` for each that is too short: { at, ... } of
 *   judged(). `closed` are the names of fields in the letters of base64 or hex that do not open.
 *   `isAllUndecided`: there is no other field.
 * - `packed` are those that did: { at, how: [the layers in their order] }.
 * The names of the fields are judged as well: `isName` marks what is said of the name and not of its value. One that
 * is too short to tell is only listed when most of it is explained by nothing: `csrf_token` is too short as well.
 * `text` is null for bytes that are no text; `bytes` are those.
 */
export function stateOf(text, bytes) {
  if (text === null || text === undefined) {
    const letters = bytes ? Buffer.from(bytes).toString('latin1') : '';
    return {
      state: 'unknown',
      closed: [''],
      why: [{ at: '', isBytes: true, ...measured(letters) }],
      undecided: [],
      packed: [],
    };
  }
  const as = open(text)?.how;
  const names = [];
  const all = leaves(text, undefined, MOST_LATER, names);
  const those = (isOne) => all.filter((l) => l.found && isOne(l.found.is)).map((l) => ({ at: l.at, ...l.found }));
  const why = those((is) => is === 'unknown');
  const undecided = those((is) => is !== 'unknown' && is !== 'readable');
  const single = all.filter((l) => !l.numbers && !l.opened);
  undecided.push(...chanceNumbers(single).map((f) => ({ ...f, is: 'numbers' })));
  if (all.isCut || names.length >= MOST_LATER) undecided.push({ at: '', is: 'cut', looked_at: all.length });
  const isPacked = (l) => l.opened && !UNPACKED.has(l.how);
  // The layers of a field in their order: base64, gzip, JSON. Those further in stand behind it in the list.
  const layers = (first, from) => {
    const how = first.how.split(', ');
    let at = `${first.at} (${first.how})`.trimStart();
    for (const l of all.slice(from + 1)) {
      if (l.at !== at || !l.opened) break;
      how.push(...l.how.split(', '));
      if (!UNPACKED.has(l.how) || l.how === 'percent') at = `${at} (${l.how})`;
      else break;
    }
    return { at: first.at, how };
  };
  const packed = [];
  let inside;
  for (const [n, leaf] of all.entries()) {
    if (inside !== undefined && leaf.at.startsWith(inside)) continue;
    if (!isPacked(leaf)) continue;
    packed.push(layers(leaf, n));
    inside = `${leaf.at} (`.trimStart();
  }
  const closed = all.filter((l) => l.sealed).map((l) => l.at);
  for (const { at, said } of toldOfNames(names)) {
    for (const [list, more] of [
      [why, said.why],
      [undecided, said.undecided],
      [packed, said.packed],
    ])
      list.push(...more.map((one) => ({ ...one, at, isName: true })));
    if (said.closed.length) closed.push(at);
  }
  const state = why.length ? 'unknown' : packed.length ? 'packed' : undecided.length ? 'undecided' : 'readable';
  // Nothing in it is known, not even a number beside it.
  const isAllUndecided =
    state === 'undecided' && !all.isCut && all.every((l) => l.opened || (l.found && l.found.is !== 'readable'));
  return { state, as, closed, why, undecided, packed, ...(isAllUndecided && { isAllUndecided }) };
}

// The same as stateOf() for a text with nothing in it.
function stateOfOne(text) {
  const found = judged(text);
  return {
    closed: isSealed(text, found) ? [''] : [],
    why: found.is === 'unknown' ? [found] : [],
    undecided: found.is === 'unknown' || found.is === 'readable' ? [] : [found],
    packed: [],
  };
}
// What is known of the names in a body, each said once: [{ at, said }].
function toldOfNames(names) {
  const seen = new Set();
  return names.flatMap(({ at, text }) => {
    if (seen.has(text)) return [];
    seen.add(text);
    // Most names hold nothing, and there can be very many.
    const said = open(text) ? stateOf(text) : stateOfOne(text);
    const undecided = said.undecided.filter((one) => one.is !== 'short' || one.unexplained);
    return [{ at, said: { ...said, undecided } }];
  });
}

// A list of numbers that could be bytes. Those that change by chance, but not as a cipher does it, are only numbers.
function judgedList(bytes) {
  const found = judged(String(bytes));
  return found.is !== 'unknown' || fillBytes(bytes) ? found : { is: 'numbers', numbers: bytes.length, bits: 8 };
}

// Every value in there with the way to it, such as `data (base64).screen.width`. A wrapped value is listed closed and
// opened. `name` is the name that was sent, where several values share one and `at` counts them. `sealed` marks what
// could not be opened, `found` is what judged() says of a text, and `numbers` a list that can be bytes or just numbers. Compressed
// texts stay closed; leavesLater() opens them too.
// On the list: `empty`, the lists and objects with nothing in them, as { at, text }.
// `most` is for whoever must not miss one, however many a page puts before it. `names`: a list that gets the names of
// all fields as { at, text }, for whoever looks for values there too, as in {"Arial": 1}.
export function leaves(value, packed, most = MOST, names = undefined) {
  const out = [];
  const walk = (v, at, opened, nested, name) => {
    if (out.length >= most || nested > (most > MOST ? DEEPEST : NESTED)) {
      out.isCut = true; // There is more
      return;
    }
    const digits = digitsOf(v);
    if (v && typeof v === 'object' && digits === undefined) {
      const bytes = opened < DEEP && bytesOfNumbers(v);
      const inside = bytes && within(`numbers ${bytes}`, { how: 'bytes', bytes }, packed);
      if (inside) walk(inside.value, `${at} (${inside.how})`.trim(), opened + 1, nested + 1);
      else if (bytes?.length >= SEALED) out.push({ at, text: String(bytes), numbers: true, found: judgedList(bytes) });
      const isList = Array.isArray(v);
      if (!Object.keys(v).length) (out.empty ??= []).push({ at, text: isList ? '[]' : '{}' });
      for (const [own, inner] of Object.entries(v)) {
        const [way, sent] = [below(at, own), v[SENT]?.get(own)];
        if (!isList && names?.length < most) names.push({ at: way, text: sent ?? own });
        walk(inner, way, opened, nested + 1, sent);
      }
      return;
    }
    const text = digits ?? String(v);
    const inside = typeof v === 'string' && opened < DEEP && v.length > 3 && open(v, packed);
    const said = { at, ...(name !== undefined && { name }), text };
    const found = !inside && typeof v === 'string' && judged(v);
    const own = found && { found, ...(isSealed(v, found) && { sealed: true }) };
    out.push({ ...said, ...(inside ? { opened: true, how: inside.how } : own) });
    if (inside) {
      const isPlain = inside.how === 'JSON' || inside.how === 'form';
      walk(inside.value, isPlain ? at : `${at} (${inside.how})`.trim(), opened + 1, nested + 1);
    }
  };
  walk(value, '', 0, 0);
  return out;
}

// The same as one value: what was wrapped stands opened under its name with the wrapping, `d (base64)`.
export function decoded(text) {
  const insideOf = (v, opened) => {
    if (opened >= DEEP || !v) return undefined;
    if (typeof v === 'string') return v.length > 3 ? open(v) : undefined;
    const bytes = typeof v === 'object' && bytesOfNumbers(v);
    return bytes ? within('', { how: 'bytes', bytes }) : undefined;
  };
  // { value } or { value, how } when something was around it.
  const walk = (v, opened, nested) => {
    if (nested > NESTED) return { value: v };
    const inside = insideOf(v, opened);
    if (inside) {
      const { value, how } = walk(inside.value, opened + 1, nested + 1);
      const inner = how ? { [`(${how})`]: value } : value;
      return isWrapped(inside) ? { value: inner, how: inside.how } : { value, how };
    }
    if (Array.isArray(v)) return { value: v.map((one) => whole(walk(one, opened, nested + 1))) };
    if (!v || typeof v !== 'object' || digitsOf(v) !== undefined) return { value: v };
    const fields = Object.entries(v).map(([name, one]) => {
      // One wrapping is written behind the name, so that the way to a value reads like that of a field.
      const { value, how } = walk(one, opened, nested + 1);
      return [how ? `${name} (${how})` : name, value];
    });
    return { value: Object.fromEntries(fields) };
  };
  const whole = ({ value, how }) => (how ? { [`(${how})`]: value } : value);
  return whole(walk(text, 0, 0));
}
const isWrapped = ({ how }) => how !== 'JSON' && how !== 'form';

// What came out of a packing goes in again when it is packed once more.
function keep(p, bytes) {
  const next = packingOf(bytes);
  p.packings.push(p.packing);
  if (next && p.packings.length < DEEP) Object.assign(p, { bytes, packing: next });
  else Object.assign(p, { isDone: true, inner: textOf(bytes) });
}
const waiting = (packed) => [...packed.values()].filter((p) => !p.isDone);

/**
 * leaves() for callers that can wait: a browser cannot unpack anything without. On the list: `isCut`, there are more,
 * and `names` of the fields.
 */
export async function leavesLater(value) {
  const packed = new Map();
  for (let layer = 0; ; layer++) {
    const names = [];
    const out = Object.assign(leaves(value, packed, MOST_LATER, names), { names });
    const closed = waiting(packed);
    if (!closed.length || layer > DEEP) return out;
    for (const p of closed) {
      while (!p.isDone) {
        const bytes = await unpackLater(p.packing, p.bytes);
        if (bytes) keep(p, bytes);
        else p.isDone = true;
      }
    }
  }
}
/** The same at once, with an `unpack` that need not wait. */
export function leavesNow(value, unpack, most) {
  const packed = new Map();
  for (let layer = 0; ; layer++) {
    const out = leaves(value, packed, most);
    const closed = waiting(packed);
    if (!closed.length || layer > DEEP) return out;
    for (const p of closed) {
      while (!p.isDone) {
        try {
          keep(p, unpack(p.packing, p.bytes));
        } catch {
          p.isDone = true; // Not packed after all, or damaged
        }
      }
    }
  }
}
/** Bytes without the packings around them, or as they are. */
export async function unpackedLater(bytes) {
  let out = bytes;
  for (let layer = 0; layer < DEEP && packingOf(out); layer++) {
    const inner = await unpackLater(packingOf(out), out);
    if (!inner) break;
    out = inner;
  }
  return out;
}
