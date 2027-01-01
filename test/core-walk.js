// What the walk of the core hears in every call of an eye, as one number for each part of it. core/src/walk/digest.rs
// makes them of the formulas, the values and the places that it hears, so a change in any of them changes the number.
import { execFileSync } from 'node:child_process';
import { core } from './built-core.js';
import { sameAsStored } from './stored.js';
import { Writer, writeCode, writeLongTexts, writeScripts, writeSettings } from '../src/core.js';
import { decodersOf } from '../src/decoders.js';
import { stepsOf } from '../src/shadow.js';

const MOST_ANSWER = 1 << 28;
export const [PROGRAM, PRECISE, MEMORY, CUT, CUT_ROUND, CUT_INSIDE, GLANCE] = [1, 2, 4, 8, 16, 32, 64];
const [SOURCES, FOR_CODE, FOR_SOME, KEEPS] = [256, 512, 1024, 4096];
/** The ways to walk. `isSecond`: with what the search for decoders found, as those behind it do. */
export const WAYS = {
  'as for decoders': { how: CUT },
  'as for a dispatcher': { how: PROGRAM | PRECISE | MEMORY | CUT_ROUND, isSecond: true },
  'cut anywhere': { how: PRECISE | CUT_INSIDE },
  'without some functions': { how: GLANCE | CUT },
  'as one piece': { how: PRECISE },
  'as for sources': { how: SOURCES },
};
/** And those of whoever makes a program of the formulas */
export const FOR_PROGRAMS = {
  'as for a program': { how: FOR_CODE | PROGRAM | PRECISE | CUT_ROUND, isSecond: true },
  'as for parts of a program': { how: FOR_CODE | FOR_SOME | PROGRAM | PRECISE | CUT },
  'with some formulas kept': { how: FOR_CODE | PROGRAM | PRECISE | KEEPS, isSecond: true },
  'with some formulas of parts kept': { how: FOR_CODE | FOR_SOME | PROGRAM | PRECISE | KEEPS },
};

// ---- What the core is asked
/** The question that `answer` in core/src/walk/digest.rs reads, with its size in front. */
function questionOf(records, steps, how, { every, log = [0, 0], settings, walks = 1 }) {
  const to = new Writer();
  writeCode(to, records);
  writeLongTexts(to, records);
  to.number(how);
  [every, ...log].forEach((n) => to.long(n));
  writeSettings(to, settings);
  to.number(walks);
  to.bytes(steps);
  to.bytes(Buffer.alloc(0)); // States from which a walk begins in the middle
  writeScripts(to, []);
  const question = to.all();
  const size = Buffer.alloc(8);
  size.writeBigUInt64LE(BigInt(question.length));
  return Buffer.concat([size, question]);
}

// ---- What it says
const COUNTS = [
  'steps',
  'skipped',
  'compared',
  'odd',
  'unhandled',
  'unwatched',
  'defined',
  'newest',
  'events',
  'a',
  'b',
];
function answerOf(bytes) {
  let at = 0;
  const next = () => Number(bytes.readBigInt64LE((at += 8) - 8));
  const answer = Object.fromEntries(COUNTS.map((name) => [name, next()]));
  answer.milliseconds = next() / 1000;
  answer.nodes = next();
  const [kind, first, second] = [next(), next(), next()];
  answer.fault = kind < 0 ? null : { kind, first, second };
  answer.chunks = Array.from({ length: next() }, () => [next(), next()]);
  answer.lines = bytes.toString('utf8', at).split('\n').filter(Boolean);
  return answer;
}
const fromCore = (question) =>
  answerOf(execFileSync(core, ['walk'], { input: question, maxBuffer: MOST_ANSWER, stdio: 'pipe' }).subarray(8));

const EVERY = 256; // Calls of an eye that one number stands for
/** Walks through a trace: what was heard, how much, and the fault if the core could not go on */
export function walked(records, { how, isSecond = false }, steps = stepsOf(records)) {
  const options = { every: EVERY, walks: isSecond ? 2 : 1 };
  if (isSecond) {
    const { calls, definitions, lists, answers, own } = decodersOf([...records]);
    options.settings = { calls, definitions, lists, answers, own };
  }
  const { milliseconds, nodes, lines, ...said } = fromCore(questionOf(records, steps, how, options));
  return said;
}
/** Collects walks and compares them with those that were stored: kept.add(name, walk), kept.compare() */
export class Kept {
  #name;
  #questions = [];
  #answers = [];
  constructor(name) {
    this.#name = `walks-${name}`;
  }
  /** Gives the walk back. */
  add(question, said) {
    this.#questions.push(question);
    this.#answers.push(said);
    return said;
  }
  compare = () => sameAsStored(this.#name, this.#questions, this.#answers);
}
