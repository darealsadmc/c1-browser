// Writes records in the format of engine/record_format.h, for tools that make a recording out of another one.
import { Buffer, crc32 } from './platform.js';
import { IDS, KINDS } from './recording.js';

export const MAGIC = Buffer.from([0x43, 0x31, 0x52, 0x45, 0x43, 0, 0, 1]);
const numbersOf = (table) => new Map(Object.entries(table).map(([number, name]) => [name, Number(number)]));
const KIND = numbersOf(KINDS);
const ID = numbersOf(IDS);
// A record that is there, and nothing more. The engine does not use its number, so every reader passes it.
export const EMPTY = 'empty';
KIND.set(EMPTY, 60000);
const TYPE = { integer: 1, double: 2, bytes: 3, latin1: 4, utf16: 5 };

function number(size, write) {
  const out = Buffer.alloc(size);
  write(out);
  return out;
}
const word = (n) => number(4, (out) => out.writeUInt32LE(n));
const long = (n) => number(8, (out) => out.writeBigUInt64LE(BigInt(n)));

function encoded(value) {
  const sized = (type, bytes) => [Buffer.from([type]), word(bytes.length), bytes];
  if (Buffer.isBuffer(value)) return sized(TYPE.bytes, value);
  if (typeof value === 'string') {
    const isWide = /[^\0-\xff]/.test(value);
    return sized(isWide ? TYPE.utf16 : TYPE.latin1, Buffer.from(value, isWide ? 'utf16le' : 'latin1'));
  }
  const isWhole = typeof value === 'bigint' || (Number.isSafeInteger(value) && value >= 0 && !Object.is(value, -0));
  if (isWhole) return [Buffer.from([TYPE.integer]), long(value)];
  return [Buffer.from([TYPE.double]), number(8, (out) => out.writeDoubleLE(value))];
}
const field = (name, value) => [Buffer.from([ID.get(name[0].toUpperCase() + name.slice(1))]), ...encoded(value)];

/** One record as RecordingReader gives it, as bytes. */
export function recordBytes({ kind, process, stream, realm, sequence, time, fields }) {
  const { arguments: args = [], stack, ...rest } = fields;
  const out = [word(process), word(KIND.get(kind)), long(sequence), long(time), word(stream), word(realm)];
  for (const [name, value] of Object.entries(rest))
    if (value !== undefined && value !== null) out.push(...field(name, value));
  if (stack) {
    out.push(
      ...field('stack', Buffer.concat(stack.flatMap((at) => [word(at.script), word(at.line), word(at.column)]))),
    );
  }
  // The kind of an argument follows its value.
  for (const { value, kind: is } of args) out.push(...field('argument', value), ...(is ? field('valueKind', is) : []));
  const body = Buffer.concat(out);
  return Buffer.concat([word(body.length), word(crc32(body)), body]);
}
