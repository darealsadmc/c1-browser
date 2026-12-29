// The Rust core beside src/step-check.js. It gets what the bytecodes do from Program there.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { codesOf, stepsOf } from '../src/shadow.js';
import { JUMPS, Program } from '../src/step-check.js';

const MAGIC = 0x31543143;
const MOST_PARAMETERS = 300;
const QUESTIONS = Object.values(JUMPS);
const name = process.platform === 'win32' ? 'c1-core.exe' : 'c1-core';
const core = fileURLToPath(new URL(`../core/target/release/${name}`, import.meta.url));
export const skip = existsSync(core) ? false : 'core/ is not built: cargo build --release';

const number = (n) => {
  const bytes = Buffer.alloc(4);
  bytes.writeInt32LE(n | 0);
  return bytes;
};
const numbers = (list) => Buffer.concat(Array.from(list, number));
const bytesOf = (list) => Buffer.from(list.buffer, list.byteOffset, list.byteLength);
function constant(v) {
  const simple = [undefined, null, false, true].indexOf(v);
  if (simple >= 0) return Buffer.of(simple);
  if (typeof v === 'number') {
    const bytes = Buffer.alloc(9, 4);
    bytes.writeDoubleLE(v, 1);
    return bytes;
  }
  if (typeof v !== 'string') return Buffer.of(6);
  return Buffer.concat([Buffer.of(5), number(v.length), Buffer.from(v, 'utf16le')]);
}

/** The bytecodes of a recording as `programs` in core/src/table.rs reads them. */
export function tablesOf(records) {
  const codes = codesOf(records);
  const parts = [number(MAGIC), number(codes.size)];
  for (const code of codes.values()) {
    const program = new Program(code);
    const { names, flags, does, next, x, y, z, lists } = program;
    const slotOf = new Map(names.map((register, n) => [register, n]));
    const parameters = Array.from({ length: MOST_PARAMETERS }, (_, n) => slotOf.get(n ? `a${n - 1}` : '<this>') ?? -1);
    const jumps = Uint8Array.from(does, (_, offset) => 1 + QUESTIONS.indexOf(program.jumps[offset]));
    parts.push(numbers([code.number, does.length, program.size]));
    for (const list of [does, flags, jumps, next, x, y, z]) parts.push(bytesOf(list));
    parts.push(number(parameters.length), numbers(parameters), number(lists.size));
    for (const [offset, list] of lists) parts.push(numbers([offset, list.length, ...list]));
    parts.push(number(code.constants.length), ...code.constants.map(constant));
  }
  return Buffer.concat(parts);
}

function read(bytes) {
  let at = 0;
  const next = () => bytes.readUInt32LE((at += 4) - 4);
  const count = () => next() + next() * 2 ** 32;
  const many = (length) => Array.from({ length }, next);
  const index = {};
  for (const total of ['steps', 'bytecodes', 'compared', 'decided', 'odd', 'unknown']) index[total] = count();
  const [stretches, ways] = [next(), next()];
  for (const list of ['way', 'position', 'caller', 'site']) index[list] = many(stretches);
  index.ways = Array.from({ length: ways }, () => {
    const [code, first, times, length] = many(4);
    return { code, first, count: times, offsets: many(length) };
  });
  return index;
}

/** { index, milliseconds }: what the core makes of these steps, and how long it read, without the files. */
export function indexOf(records, steps = stepsOf(records)) {
  const folder = mkdtempSync(join(tmpdir(), 'c1-core-'));
  const [tables, trace, index] = ['tables', 'steps', 'index'].map((file) => join(folder, file));
  try {
    writeFileSync(tables, tablesOf(records));
    writeFileSync(trace, steps);
    const took = execFileSync(core, [tables, trace, index], { encoding: 'utf8', stdio: 'pipe' });
    return { index: read(readFileSync(index)), milliseconds: Number(took) / 1000 };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
