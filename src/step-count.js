// Counts the steps of a trace by function and script, without following a single value. So it needs little memory for
// a trace of any length, and it goes on behind a hole.
//
// A step can only be read when the bytecodes of its function are known, since the bytecode says how many numbers
// belong to it. When the code of one function is missing, or a part of the trace, everything after it is out of step.
// This begins again at the next place where a known function starts and the next PROOF entries fit exactly, and says
// how many bytes it passed over. What the values of the steps were is not known behind a hole, so this can count and
// nothing else.
import { Unpacker } from './answers.js';
import { endsEarly } from './call-trace.js';
import { Buffer } from './platform.js';
import { codesOf } from './shadow.js';

const PROOF = 300; // Entries that have to fit before a place counts as found
const AHEAD = 1 << 20; // Bytes that must follow such a place, so that the proof does not run into the end of a piece
const PIECE = 4 << 20;
const MOST_ARGUMENTS = 300;

const signed = (z) => (z % 2 ? -(z + 1) / 2 : z / 2);
class Misfit extends Error {}

function knownFunctions(record) {
  return [...codesOf([record]).values()].map((code) => {
    const list = [...code.at.values()];
    // Those that look a variable up by its name are not followed by the number of a context.
    const withContext = list.filter(({ name }) => /ContextSlot/.test(name) && !/Lookup/.test(name));
    return {
      number: code.number,
      script: code.script,
      start: code.start,
      end: code.end,
      bytecodes: list.length,
      next: new Map(list.map(({ offset, next }) => [offset, next])),
      withContext: new Set(withContext.map(({ offset }) => offset)),
      steps: 0,
      calls: 0,
    };
  });
}

function passValue(from) {
  const kind = from.varint();
  if (kind > 9) throw new Misfit();
  if (kind === 4 || kind === 6 || kind === 7) from.varint();
  if (kind === 5) {
    from.varint();
    from.varint();
  }
}

function passDefinition(from) {
  const isText = from.varint();
  if (isText > 1) throw new Misfit();
  from.varint();
  if (!isText) {
    from.text();
    from.text();
    return;
  }
  from.varint();
  for (let n = from.varint(); n; n--) from.varint();
}

// One thread of a trace.
class Thread {
  functions = new Map();
  steps = 0;
  holes = 0;
  skipped = 0; // Bytes
  #frames = [];
  #rest = Buffer.alloc(0);
  #waiting = [];
  #size = 0;
  isCut = false; // It reached the length it may have, and what came later is missing
  #isLost = false;

  know(record) {
    for (const f of knownFunctions(record)) this.functions.set(f.number, f);
  }
  take(record) {
    const bytes = record.fields.value;
    this.isCut ||= endsEarly([record]);
    this.#waiting.push(bytes);
    this.#size += bytes.length;
    if (this.#size > PIECE) this.#read(false);
  }
  end() {
    this.#read(true);
    this.skipped += this.#rest.length;
    this.#rest = Buffer.alloc(0);
  }

  // Reads one entry onto `frames`. Only what is `real` counts.
  #entry(from, frames, isReal) {
    const head = from.varint();
    const rest = Math.floor(head / 4);
    const kind = head % 4;
    if (kind === 3) {
      passDefinition(from);
      return;
    }
    if (kind === 0) {
      const frame = frames.at(-1);
      if (!frame) throw new Misfit();
      const at = frame.next + signed(Math.floor(rest / 2));
      if (rest % 2) passValue(from);
      const next = frame.code.next.get(at);
      if (next === undefined) throw new Misfit();
      if (frame.code.withContext.has(at)) from.varint();
      frame.next = next;
      if (!isReal) return;
      frame.code.steps++;
      this.steps++;
      return;
    }
    if (kind === 2) {
      if (rest > frames.length) throw new Misfit();
      frames.length -= rest;
      return;
    }
    const code = this.functions.get(from.varint());
    const given = from.varint();
    if (!code || given > MOST_ARGUMENTS) throw new Misfit();
    for (let n = given; n; n--) passValue(from);
    frames.length = Math.max(0, frames.length - rest);
    frames.push({ code, next: 0 });
    if (isReal) code.calls++;
  }

  #fits(bytes, at) {
    const from = new Unpacker(bytes);
    from.goTo(at);
    const frames = [];
    try {
      for (let n = 0; n < PROOF && !from.done; n++) this.#entry(from, frames, false);
      return true;
    } catch {
      return false;
    }
  }

  #read(isLast) {
    const bytes = Buffer.concat([this.#rest, ...this.#waiting]);
    this.#waiting = [];
    this.#size = 0;
    const from = new Unpacker(bytes);
    let whole = 0; // Everything before it is done
    while (whole < bytes.length) {
      if (this.#isLost) {
        const last = isLast ? bytes.length : bytes.length - AHEAD;
        let at = whole;
        while (at < last && !(bytes[at] % 4 === 1 && this.#fits(bytes, at))) at++;
        this.skipped += at - whole;
        whole = at;
        if (at >= last) break;
        this.#isLost = false;
        this.#frames = [];
      }
      from.goTo(whole);
      try {
        for (; !from.done; whole = from.at) this.#entry(from, this.#frames, true);
      } catch (error) {
        // An entry that goes on in the next piece is no hole.
        if (!(error instanceof Misfit) && !isLast && bytes.length - whole < AHEAD) break;
        this.#isLost = true;
        this.holes++;
        this.skipped++;
        whole++;
      }
    }
    this.#rest = Buffer.from(bytes.subarray(whole));
  }
}

/**
 * `each(tell)` gives every record of a trace to `tell`, and is asked twice: the code of a function can stand behind
 * its first steps. Gives [{ thread, steps, holes, skipped, isCut, functions: [{ number, script, start, end, bytecodes,
 * steps, calls }] }], the thread with the most steps first. With holes or when it is cut, the counts are at least.
 */
export function countSteps(each) {
  const threads = new Map();
  const of = ({ process, stream }) => {
    const key = `${process}:${stream}`;
    if (!threads.has(key)) threads.set(key, new Thread());
    return threads.get(key);
  };
  each((record) => record.kind === 'FunctionCode' && of(record).know(record));
  each((record) => record.kind === 'Steps' && of(record).take(record));
  const counted = [...threads].map(([thread, read]) => {
    read.end();
    const ran = [...read.functions.values()].filter(({ calls }) => calls);
    const functions = ran.map(({ next, withContext, ...rest }) => rest).sort((a, b) => b.steps - a.steps);
    return { thread, steps: read.steps, holes: read.holes, skipped: read.skipped, isCut: read.isCut, functions };
  });
  return counted.sort((a, b) => b.steps - a.steps);
}
