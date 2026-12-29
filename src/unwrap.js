// Takes apart what a site sends: JSON, forms, percent signs, base64, hex, JWTs, data addresses and compressed texts,
// also inside each other.
import { unpackLater } from './platform.js';

const DEEP = 8;
/** For whoever has to say what an answer of "nothing found" means. */
export const OPENED = `JSON, forms with and without parts, percent signs, base64, hex, JWTs, data addresses, gzip and deflate, up to ${DEEP} layers deep`;
const SEALED = 32; // A shorter value is an ordinary number or name.
const NESTED = 60;
const DEEPEST = 1000;
const MOST = 5000;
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
// base64 in one spelling: sites also use the one for addresses, and leave out the "=" at the end.
export const plainBase64 = (text) => text.replaceAll('-', '+').replaceAll('_', '/').replace(/=+$/, '');
export function fromBase64(text) {
  try {
    return Uint8Array.from(atob(plainBase64(text)), (c) => c.charCodeAt(0));
  } catch {
    return undefined;
  }
}

function fromHex(text) {
  return Uint8Array.from(text.match(/../g), (pair) => parseInt(pair, 16));
}
// The bytes that a text of letters and digits stands for.
function coded(text) {
  if (/^(?:[\da-f]{2}){6,}$/i.test(text)) return { how: 'hex', bytes: fromHex(text) };
  if (/^[\w+/-]{12,}={0,2}$/.test(text)) return { how: 'base64', bytes: fromBase64(text) };
  return undefined;
}
const packingOf = ([a, b] = []) =>
  a === 0x1f && b === 0x8b ? 'gzip' : a === 0x78 && [0x01, 0x5e, 0x9c, 0xda].includes(b) ? 'deflate' : undefined;

function partsOf(text) {
  const [, boundary] = /^--([^\r\n]+)\r?\n/.exec(text) ?? [];
  if (!boundary) return undefined;
  const fields = {};
  for (const part of text.split(`--${boundary}`)) {
    const [, head, value] = /^\r?\n([^]*?)\r?\n\r?\n([^]*?)(?:\r?\n)?$/.exec(part) ?? [];
    const name = /name="([^"]*)"/.exec(head)?.[1];
    if (name !== undefined) fields[name in fields ? `${name} (again)` : name] = value;
  }
  return Object.keys(fields).length ? { value: fields, how: 'form' } : undefined;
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

// `packed` maps texts that hold something compressed to what was in them.
function open(text, packed) {
  if (/^\s*[[{"]/.test(text)) {
    try {
      return { value: JSON.parse(text), how: 'JSON' };
    } catch {}
  }
  const known = text.startsWith('data:') ? addressOf(text) : text.startsWith('--') ? partsOf(text) : tokenOf(text);
  if (known) return known;
  if (/^[^\s=&{["]+=[^\s]*$/.test(text) && !/^[\w+/-]+=+$/.test(text)) {
    const fields = {};
    for (const [name, value] of new URLSearchParams(text)) fields[name in fields ? `${name} (again)` : name] = value;
    return { value: fields, how: 'form' };
  }
  if (/%[0-9a-f]{2}/i.test(text)) {
    try {
      return { value: decodeURIComponent(text), how: 'percent' };
    } catch {}
  }
  const { how, bytes } = coded(text) ?? {};
  if (!bytes) return undefined;
  const packing = packingOf(bytes);
  if (packing) {
    if (!packed) return undefined;
    if (!packed.has(text)) packed.set(text, { packing, bytes });
    const { inner } = packed.get(text);
    return inner === undefined ? undefined : { value: inner, how: `${how}, ${packing}` };
  }
  const inner = textOf(bytes);
  return inner ? { value: inner, how } : undefined;
}
// Long, in the letters of base64 or hex, and nothing we know how to open: encrypted, or packed by the page's own code.
// A digest is not: nothing is in it.
const DIGEST = /^(?:[\da-f]{32}|[\da-f]{40}|[\da-f]{64}|[\da-f]{128})$/i;
const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i; // A number and nothing more, though its letters are those of base64
const isSealed = (text) =>
  text.length >= SEALED &&
  !DIGEST.test(text) &&
  !UUID.test(text) &&
  !!coded(text) &&
  /\d/.test(text) &&
  /[a-z]/i.test(text);

// Whether a body can be read as it is: `as` JSON or form, and `closed` are the fields whose values cannot.
export function readable(text) {
  const how = open(text)?.how;
  if (how !== 'JSON' && how !== 'form') return undefined;
  const closed = leaves(text).filter((l) => l.sealed);
  return { as: how, closed: closed.map((l) => l.at) };
}

// Every value in there with the way to it, such as `data (base64).screen.width`. A wrapped value is listed closed and
// opened. `sealed` marks what could not be opened. Compressed texts stay closed; leavesLater() opens them too.
// `most` is for whoever must not miss one, however many a page puts before it.
export function leaves(value, packed, most = MOST) {
  const out = [];
  const walk = (v, at, opened, nested) => {
    if (out.length >= most || nested > (most > MOST ? DEEPEST : NESTED)) return;
    if (v && typeof v === 'object') {
      for (const [name, inner] of Object.entries(v)) walk(inner, at ? `${at}.${name}` : name, opened, nested + 1);
      return;
    }
    const text = String(v);
    const inside = typeof v === 'string' && opened < DEEP && v.length > 3 && open(v, packed);
    out.push({ at, text, ...(inside ? { opened: true } : typeof v === 'string' && isSealed(v) && { sealed: true }) });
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
  const walk = (v, opened, nested) => {
    if (nested > NESTED) return v;
    if (Array.isArray(v)) return v.map((inner) => walk(inner, opened, nested + 1));
    if (v && typeof v === 'object')
      return Object.fromEntries(Object.entries(v).map(([name, inner]) => named(name, inner, opened, nested + 1)));
    const inside = typeof v === 'string' && opened < DEEP && v.length > 3 && open(v);
    if (!inside) return v;
    const value = walk(inside.value, opened + 1, nested + 1);
    return isWrapped(inside) ? { [`(${inside.how})`]: value } : value;
  };
  const named = (name, v, opened, nested) => {
    const value = walk(v, opened, nested);
    // One wrapping is written behind the name, so that the way to a value reads like that of a field.
    const [only] = typeof v === 'string' && value && typeof value === 'object' ? Object.keys(value) : [];
    return only?.startsWith('(') && Object.keys(value).length === 1 ? [`${name} ${only}`, value[only]] : [name, value];
  };
  return walk(text, 0, 0);
}
const isWrapped = ({ how }) => how !== 'JSON' && how !== 'form';

/** leaves() for callers that can wait: a browser cannot unpack anything without. */
export async function leavesLater(value) {
  const packed = new Map();
  for (let layer = 0; ; layer++) {
    const out = leaves(value, packed);
    const closed = [...packed.values()].filter((p) => !p.tried);
    if (!closed.length || layer > DEEP) return out;
    for (const p of closed) {
      p.tried = true;
      const bytes = await unpackLater(p.packing, p.bytes);
      p.inner = bytes ? textOf(bytes) : undefined;
    }
  }
}
/** The same at once, with an `unpack` that need not wait. */
export function leavesNow(value, unpack, most) {
  const packed = new Map();
  for (let layer = 0; ; layer++) {
    const out = leaves(value, packed, most);
    const closed = [...packed.values()].filter((p) => !p.tried);
    if (!closed.length || layer > DEEP) return out;
    for (const p of closed) {
      p.tried = true;
      try {
        p.inner = textOf(unpack(p.packing, p.bytes));
      } catch {} // Not packed after all, or damaged
    }
  }
}
