// Writes recordings the way the browser does, so that tests can have a page do anything without a browser.
import zlib from 'node:zlib';
import { IDS, KINDS } from '../src/recording.js';

const MAGIC = Buffer.from([0x43, 0x31, 0x52, 0x45, 0x43, 0, 0, 1]);
const numberOf = (table) => Object.fromEntries(Object.entries(table).map(([n, name]) => [name, Number(n)]));
const KIND = numberOf(KINDS);
const ID = numberOf(IDS);
const INTEGER = 1;
const DOUBLE = 2;
const BYTES = 3;
const LATIN1 = 4;
const UTF16 = 5;

const word = (n) => {
  const out = Buffer.alloc(4);
  out.writeUInt32LE(n);
  return out;
};
const long = (n) => {
  const out = Buffer.alloc(8);
  out.writeBigUInt64LE(BigInt(n));
  return out;
};
const double = (n) => {
  const out = Buffer.alloc(8);
  out.writeDoubleLE(n);
  return out;
};
const sized = (type, bytes) => [Buffer.from([type]), word(bytes.length), bytes];

function encode(value) {
  if (typeof value === 'string') {
    return /[^\0-\xff]/.test(value)
      ? sized(UTF16, Buffer.from(value, 'utf16le'))
      : sized(LATIN1, Buffer.from(value, 'latin1'));
  }
  if (Buffer.isBuffer(value)) return sized(BYTES, value);
  const whole = typeof value === 'bigint' || (Number.isSafeInteger(value) && value >= 0);
  return whole ? [Buffer.from([INTEGER]), long(value)] : [Buffer.from([DOUBLE]), double(value)];
}
const field = (name, value) => [Buffer.from([ID[name[0].toUpperCase() + name.slice(1)]]), ...encode(value)];
const places = (stack) => Buffer.concat(stack.flatMap((s) => [word(s.script), word(s.line), word(s.column)]));

function fieldsOf({ arguments: args = [], stack, ...rest }) {
  const out = Object.entries(rest).flatMap(([name, value]) => (value === undefined ? [] : field(name, value)));
  if (stack) out.push(...field('stack', places(stack)));
  // The kind of an argument follows its value.
  for (const { value, kind } of args) out.push(...field('argument', value), ...field('valueKind', kind));
  return Buffer.concat(out);
}

export class Recording {
  #parts = [MAGIC];
  #sequences = new Map();
  #ms = 0;

  // `at` is in milliseconds. Without it every record comes one millisecond after the last.
  add(kind, fields, { process = 7, stream = 1, realm = 1, at = this.#ms + 1 } = {}) {
    this.#ms = Math.max(this.#ms, at);
    const key = `${process}:${stream}`;
    const sequence = this.#sequences.get(key) ?? 0;
    this.#sequences.set(key, sequence + 1);
    const body = Buffer.concat([
      word(process),
      word(KIND[kind]),
      long(sequence),
      long(Math.round(at * 1e6)),
      word(stream),
      word(realm),
      fieldsOf(fields),
    ]);
    this.#parts.push(word(body.length), word(zlib.crc32(body)), body);
    return this;
  }

  // Nothing happens for a while.
  wait(ms) {
    this.#ms += ms;
  }

  get bytes() {
    return Buffer.concat(this.#parts);
  }
}

// The same recording as the files the browser makes of a long one. A part never ends inside a record.
export function inParts(bytes, count) {
  const parts = [];
  let [from, at] = [MAGIC.length, MAGIC.length];
  while (at < bytes.length) {
    at += 8 + bytes.readUInt32LE(at);
    if (at < bytes.length && at - from < bytes.length / count) continue;
    parts.push(Buffer.concat([MAGIC, bytes.subarray(from, at)]));
    from = at;
  }
  return parts;
}
