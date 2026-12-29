// What a font holds, from its own tables: its name, how many glyphs it has, and for which characters. A character that
// it lacks would be drawn in another font, so nobody can see from a line of letters alone what is in it.
import { unpackLater } from './platform.js';

const MOST = 70_000; // Characters. There are fonts with all of Chinese
const viewOf = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const tagAt = (bytes, at) => String.fromCharCode(...bytes.subarray(at, at + 4));

// WOFF2 writes a number for each of these tables.
const KNOWN =
  'cmap head hhea hmtx maxp name OS/2 post cvt_ fpgm glyf loca prep CFF_ VORG EBDT EBLC gasp hdmx kern LTSH PCLT VDMX vhea vmtx BASE GDEF GPOS GSUB EBSC JSTF MATH CBDT CBLC COLR CPAL SVG_ sbix acnt avar bdat bloc bsln cvar fdsc feat fmtx fvar gvar hsty just lcar mort morx opbd prop trak Zapf Silf Glat Gloc Feat Sill'
    .split(' ')
    .map((tag) => tag.replace('_', ' '));

// Each gives a function: the bytes of a table by its name, or nothing.
function plainTables(bytes, from = 0) {
  const v = viewOf(bytes);
  const places = new Map();
  for (let n = 0; n < v.getUint16(from + 4); n++) {
    const at = from + 12 + n * 16;
    places.set(tagAt(bytes, at), [v.getUint32(at + 8), v.getUint32(at + 12)]);
  }
  return (tag) => places.has(tag) && bytes.subarray(places.get(tag)[0], places.get(tag)[0] + places.get(tag)[1]);
}
function woffTables(bytes) {
  const v = viewOf(bytes);
  const places = new Map();
  for (let n = 0; n < v.getUint16(12); n++) {
    const at = 44 + n * 20;
    places.set(
      tagAt(bytes, at),
      [4, 8, 12].map((more) => v.getUint32(at + more)),
    );
  }
  return async (tag) => {
    if (!places.has(tag)) return undefined;
    const [from, packed, size] = places.get(tag);
    const own = bytes.subarray(from, from + packed);
    return packed < size ? unpackLater('deflate', own) : own;
  };
}
async function woff2Tables(bytes) {
  const v = viewOf(bytes);
  if (tagAt(bytes, 4) === 'ttcf') return () => undefined; // Several fonts that share their tables
  let at = 48;
  const number = () => {
    let value = 0;
    for (let n = 0; n < 5; n++) {
      const byte = v.getUint8(at++);
      value = value * 128 + (byte & 127);
      if (byte < 128) break;
    }
    return value;
  };
  const places = new Map();
  let from = 0;
  for (let n = v.getUint16(12); n > 0; n--) {
    const flags = v.getUint8(at++);
    let tag = KNOWN[flags & 63];
    if (!tag) {
      tag = tagAt(bytes, at);
      at += 4;
    }
    let size = number();
    const isOfOutline = tag === 'glyf' || tag === 'loca';
    if (flags >> 6 !== (isOfOutline ? 3 : 0)) size = number(); // Written in another way
    places.set(tag, [from, from + size]);
    from += size;
  }
  const all = await unpackLater('br', bytes.subarray(at, at + v.getUint32(20)));
  return (tag) => all && places.has(tag) && all.subarray(...places.get(tag));
}
function tablesOf(bytes, format) {
  if (format === 'WOFF2') return woff2Tables(bytes);
  if (format === 'WOFF') return woffTables(bytes);
  return plainTables(bytes, format === 'font collection' ? viewOf(bytes).getUint32(12) : 0);
}

function inSegments(v, at, add) {
  const count = v.getUint16(at + 6) / 2;
  const [ends, starts] = [at + 14, at + 16 + count * 2];
  const [deltas, ranges] = [starts + count * 2, starts + count * 4];
  for (let n = 0; n < count * 2; n += 2) {
    const [from, to, delta, range] = [starts, ends, deltas, ranges].map((list) => v.getUint16(list + n));
    for (let c = from; c <= to && c < 0xffff; c++) {
      const place = ranges + n + range + (c - from) * 2;
      const own = range ? place + 2 <= v.byteLength && v.getUint16(place) : c;
      if (range ? own : (own + delta) & 0xffff) add(c);
    }
  }
}
function inGroups(v, at, add) {
  for (let n = 0; n < v.getUint32(at + 12); n++) {
    const place = at + 16 + n * 12;
    const last = Math.min(v.getUint32(place + 4), 0x10ffff);
    for (let c = v.getUint32(place); c <= last; c++) if (!add(c)) return;
  }
}
function inList(v, at, add) {
  const first = v.getUint16(at + 6);
  for (let n = 0; n < v.getUint16(at + 8); n++) if (v.getUint16(at + 10 + n * 2)) add(first + n);
}
const READERS = { 4: inSegments, 6: inList, 12: inGroups };

// All tables of characters together: a browser takes one, and the others are the same or less.
function charactersOf(table) {
  const v = viewOf(table);
  const found = new Set();
  const add = (c) => found.size < MOST && !!found.add(c);
  for (let n = 0; n < v.getUint16(2); n++) {
    const record = 4 + n * 8;
    const isUnicode = [0, 3].includes(v.getUint16(record));
    const at = v.getUint32(record + 4);
    if (isUnicode) READERS[v.getUint16(at)]?.(v, at, add);
  }
  return [...found].sort((a, b) => a - b);
}

const FAMILY = [16, 1]; // The numbers of names, the better one first
function familyOf(table) {
  const v = viewOf(table);
  const texts = v.getUint16(4);
  const names = new Map();
  for (let n = 0; n < v.getUint16(2); n++) {
    const at = 6 + n * 12;
    const [platform, , , name, size, from] = [0, 2, 4, 6, 8, 10].map((more) => v.getUint16(at + more));
    if (platform !== 3 || names.has(name)) continue;
    names.set(name, new TextDecoder('utf-16be').decode(table.subarray(texts + from, texts + from + size)));
  }
  return names.get(FAMILY.find((name) => names.has(name)));
}

/** { family, glyphs, characters } of a font. What its tables do not say, or say wrongly, is left out. */
export async function fontOf(bytes, format) {
  const out = {};
  const read = async (tables, tag, name, reader) => {
    const table = await tables(tag);
    if (table?.length) out[name] = reader(table);
  };
  try {
    const tables = await tablesOf(bytes, format);
    await read(tables, 'cmap', 'characters', charactersOf);
    await read(tables, 'maxp', 'glyphs', (table) => viewOf(table).getUint16(4));
    await read(tables, 'name', 'family', familyOf);
  } catch (e) {
    if (!(e instanceof RangeError)) throw e; // Cut, or a table that points out of the file
  }
  return out;
}
