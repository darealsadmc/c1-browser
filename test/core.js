// The Rust core beside src/step-check.js. It gets what the bytecodes do from Program there.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Writer } from '../src/core.js';
import { bothLongTexts } from '../src/long-texts.js';
import { BUILT } from '../src/platform.js';
import { codesOf, stepsOf } from '../src/shadow.js';
import { JUMPS, NO_CALLER, Program, StepCheck } from '../src/step-check.js';

const MAGIC = 0x32543143;
const NO_REGISTER = -(2 ** 31);
const MOST_PARAMETERS = 300;
const QUESTIONS = Object.values(JUMPS);
const built = process.env.C1_CORE ?? fileURLToPath(new URL('../core/target', import.meta.url));
/** Where a program of the core lies */
export const programOf = (name) => join(built, 'release', process.platform === 'win32' ? `${name}.exe` : name);
export const core = programOf('c1-core');
process.env.C1_CORE = built; // Where src/platform.js looks for it in a test
export const skip =
  !(existsSync(core) && existsSync(join(built, BUILT))) &&
  'core/ is not built, C1_CORE is its target folder if that lies elsewhere: cargo build --release, and the same with -p c1-core-wasm --target wasm32-unknown-unknown'; // prettier-ignore

/** What c1-compare answers to each of these lines, as text. `more`: what its environment holds besides */
export function saysOf(what, lines, more = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'c1-compare-'));
  try {
    const file = join(folder, 'lines');
    writeFileSync(file, lines.map((line) => JSON.stringify(line)).join('\n'));
    const env = { ...process.env, ...more };
    const out = execFileSync(programOf('c1-compare'), [what, file], { encoding: 'utf8', maxBuffer: 1 << 29, env });
    return out.trimEnd().split('\n');
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** The same where every answer is JSON */
export const answersOf = (...asked) => saysOf(...asked).map((line) => JSON.parse(line));

/** What c1-compare says when it gets files with these contents */
export function saidOf(what, contents) {
  const folder = mkdtempSync(join(tmpdir(), 'c1-said-'));
  try {
    const files = Object.entries(contents).map(([name, bytes]) => {
      const file = join(folder, name);
      writeFileSync(file, bytes);
      return [name, file];
    });
    return answersOf(what, [Object.fromEntries(files)])[0];
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

const number = (n) => {
  const bytes = Buffer.alloc(4);
  bytes.writeInt32LE(n | 0);
  return bytes;
};
const numbers = (list) => Buffer.concat(Array.from(list, number));
const bytesOf = (list) => Buffer.from(list.buffer, list.byteOffset, list.byteLength);
const text = (v) => Buffer.concat([number(v.length), Buffer.from(v, 'utf16le')]);
function constant(v) {
  const simple = [undefined, null, false, true].indexOf(v);
  if (simple >= 0) return Buffer.of(simple);
  if (typeof v === 'number') {
    const bytes = Buffer.alloc(9, 4);
    bytes.writeDoubleLE(v, 1);
    return bytes;
  }
  if (typeof v === 'bigint') {
    const to = new Writer();
    to.constant(v);
    return Buffer.from(to.all());
  }
  if (typeof v !== 'string') return Buffer.of(6);
  return Buffer.concat([Buffer.of(5), text(v)]);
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
    const registers = names.map((name) => {
      if (typeof name !== 'string') return NO_REGISTER; // An operand that is none has a place as well
      if (!/^[ra]/.test(name)) return name === '<this>' ? -1 : NO_REGISTER;
      return name[0] === 'a' ? -2 - name.slice(1) : Number(name.slice(1));
    });
    parts.push(number(parameters.length), numbers(parameters), numbers(registers), number(lists.size));
    for (const [offset, list] of lists) parts.push(numbers([offset, list.length, ...list]));
    parts.push(number(code.constants.length), ...code.constants.map(constant));
  }
  const { constants, inSource } = bothLongTexts(records);
  for (const list of [constants, inSource]) parts.push(number(list.length), ...list.map(text));
  return Buffer.concat(parts);
}

// As `numbers` in core/src/fault.rs has them.
const WHY = [
  () => 'the trace ends inside of a number',
  () => 'the trace cannot be read',
  () => 'A step outside any function',
  (_, offset) => `No bytecode at ${offset}`,
  () => 'A function without its bytecodes: the trace cannot be read',
];
function read(bytes) {
  let at = 0;
  const next = () => bytes.readUInt32LE((at += 4) - 4);
  const count = () => next() + next() * 2 ** 32;
  const many = (length) => Array.from({ length }, next);
  const index = {};
  for (const total of ['steps', 'bytecodes', 'compared', 'decided', 'odd', 'unknown']) index[total] = count();
  const [stretches, ways, holes, firstBehind] = many(4);
  index.firstBehind = firstBehind === NO_CALLER ? Infinity : firstBehind;
  for (const list of ['way', 'position', 'caller', 'site']) index[list] = many(stretches);
  index.ways = Array.from({ length: ways }, () => {
    const [code, first, times, length] = many(4);
    return { code, first, count: times, offsets: many(length) };
  });
  index.holes = Array.from({ length: holes }, () => {
    const [from, to, kind, a, b] = many(5);
    return { from, to, why: WHY[kind](a, b | 0) };
  });
  return index;
}

/** { index, milliseconds }: what the core makes of these steps, and how long it read, without the files. */
export function indexOf(records, steps = stepsOf(records), { goesOn = false } = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'c1-core-'));
  const [tables, trace, index] = ['tables', 'steps', 'index'].map((file) => join(folder, file));
  try {
    writeFileSync(tables, tablesOf(records));
    writeFileSync(trace, steps);
    const took = execFileSync(core, [tables, trace, index, ...(goesOn ? ['goes-on'] : [])], {
      encoding: 'utf8',
      stdio: 'pipe',
    });
    return { index: read(readFileSync(index)), milliseconds: Number(took) / 1000 };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

// The core names no functions, and not every kind of number that is wrong.
const shortly = (why) =>
  /^No bytecode at -?\d+/.exec(why)?.[0] ??
  (/^(a number|the (number|length)) /.test(why) ? 'the trace cannot be read' : why);
/** The same from src/step-check.js. */
export function fromJavaScript(records, steps = stepsOf(records), { goesOn = false, ...options } = {}) {
  const check = new StepCheck(records, steps, {}, options).run(steps.length, { goesOn }).end();
  const { stretches, bytecodes, compared, decided, odd, firstBehind } = check;
  const lists = ['way', 'position', 'caller', 'site'].map((name) => [name, [...check[name].slice(0, stretches)]]);
  const ways = check.ways.map(({ code, first, count, offsets }) => ({ code, first, count, offsets }));
  const holes = check.holes.map(({ from, to, why }) => ({ from, to, why: shortly(why) }));
  return {
    steps: check.steps,
    bytecodes,
    compared,
    decided,
    odd,
    firstBehind,
    ...Object.fromEntries(lists),
    ways,
    holes,
  };
}
