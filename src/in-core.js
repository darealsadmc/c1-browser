// Runs core/, the part of the analysis that is written in Rust, inside of this thread as WASM: in Node, and in the
// worker of the C1 page, which can start no program. Nothing in here is analysis. Question and answer are bytes, see
// src/core.js. The steps of the trace are handed over in pieces, so a long one is not in memory twice. A question ends
// with its answer; a VM that is looked at stays open in a core of its own, see OpenCore.
import { TooMuch, begins, outside, wasStopped } from './limit.js';
import { Buffer, collect, CORE_KEEPS, coreAt, readCore } from './platform.js';

const VERBS = ['decoders', 'dispatcher', 'follow', 'slice', 'same'];
const SPARE = 0.1; // Of what a question may use: what a core may hold before it
const NOWHERE = 2 ** 32 - 1; // For a group of a pattern that found nothing
let known = { at: null, module: null }; // The core that was read last
let idle = null; // One that has nothing to do

// Where a pattern finds something, for one that core/src/regexp.rs does not know: for each time how many groups it has,
// the whole counted as one, and where each begins and ends.
function placesOf(pattern, flags, text, most) {
  const out = [];
  let times = 0;
  for (const { indices } of text.matchAll(new RegExp(pattern, `${flags.replace(/[dg]/g, '')}dg`))) {
    out.push(indices.length, ...indices.flatMap((place) => place ?? [NOWHERE, NOWHERE]));
    if (++times >= most) break;
  }
  return out;
}
// Fields as deepFields() of src/deep-fields.js gives them, in numbers: how many layers have them, for each layer its
// length and its letters, and for each field where it stands in the whole text and where in which layer.
function numbersOf(fields) {
  const layers = new Map();
  for (const { layer } of fields) if (!layers.has(layer.text)) layers.set(layer.text, layers.size);
  const out = [layers.size];
  for (const text of layers.keys()) {
    out.push(text.length);
    for (let n = 0; n < text.length; n++) out.push(text.charCodeAt(n));
  }
  for (const { from, to, layer } of fields) out.push(from, to, layers.get(layer.text), layer.from, layer.to);
  return out;
}
// The rules of chrome://c1 stand in the browser itself, and those of an older one refuse every WebAssembly.
function compiled(bytes) {
  try {
    return new WebAssembly.Module(bytes);
  } catch (e) {
    if (!/Content Security Policy/i.test(e.message)) throw e;
    throw new Error('this C1 is older than its interface and does not run c1-core.wasm: it needs a newer build', { cause: e }); // prettier-ignore
  }
}
const MISSING =
  'c1-core.wasm is missing, the analysis in Rust. In core/: cargo build --release -p c1-core-wasm --target wasm32-unknown-unknown'; // prettier-ignore
function begun(at) {
  if (!at) throw new Error(MISSING);
  if (known.at !== at) [known, idle] = [{ at, module: compiled(readCore(at)) }, null];
  let places = [];
  // What is worked on: { traces: [{ steps, ended, isStopped }], goesOn, asks, does }
  const work = { now: null };
  const read = (from, size, kind) => Buffer.from(exports.memory.buffer, from >>> 0, size >>> 0).toString(kind);
  const { exports } = new WebAssembly.Instance(known.module, {
    c1: {
      read(trace, from, to, size) {
        const [begin, length] = [from >>> 0, size >>> 0];
        const { steps } = work.now.traces[trace];
        new Uint8Array(exports.memory.buffer, to >>> 0, length).set(steps.subarray(begin, begin + length));
      },
      goes_on(trace, look, at, step, used) {
        const part = (at >>> 0) / (work.now.traces[trace].steps.length || 1);
        const text = `step ${step} of the trace, ${Math.floor(part * 100)} % of it`;
        return work.now.goesOn(look, { text, part }, used >>> 0, trace) ? 1 : 0;
      },
      ended(trace) {
        const { ended } = work.now.traces[trace];
        if (!ended) return -1;
        places = Array.from({ length: ended.length }, (_, n) => ended.charCodeAt(n));
        return places.length;
      },
      is_stopped: (trace) => Number(work.now.traces[trace].isStopped ?? false),
      finds(pattern, a, flags, b, text, c, most) {
        try {
          places = placesOf(read(pattern, a * 2, 'utf16le'), read(flags, b), read(text, c * 2, 'utf16le'), most >>> 0);
        } catch {
          return -1; // V8 cannot read this pattern either, or has no room to search with it
        }
        return places.length;
      },
      asks(to, a, text, b, isBytes, isConstant) {
        const said = { to: read(to, a * 2, 'utf16le'), text: read(text, b * 2, 'utf16le') };
        const fields = work.now.asks({ ...said, isBytes: isBytes === 1, isConstant: isConstant === 1 });
        if (!fields) return -1;
        places = numbersOf(fields);
        return places.length;
      },
      does: (from, size) => work.now.does(Buffer.from(exports.memory.buffer, from >>> 0, size >>> 0)),
      found(to) {
        new Uint32Array(exports.memory.buffer, to >>> 0, places.length).set(places);
        places = [];
      },
    },
  });
  return Object.assign(work, { exports });
}
// Writes bytes to where the core reads its question.
function write({ exports }, bytes) {
  const at = exports.question(bytes.length) >>> 0;
  new Uint8Array(exports.memory.buffer, at, bytes.length).set(bytes);
}
const answerOf = ({ exports }, size) =>
  Buffer.from(new Uint8Array(exports.memory.buffer, exports.answered() >>> 0, Math.abs(size)));
/**
 * { answer, ended } of the core to a question, or { why } it gave none. `question`: bytes. `steps`: those of the trace.
 * `stages`: for whoever waits, what each walk through the trace is called, or { behind } for work that comes after
 * them: an end there gives no answer and throws. `ended`: words for where it stopped early. `asks` is asked about each
 * text that is handed out, see followFrom() of src/core.js, and `does` hears what sliceFrom() there explains.
 */
export function askCore(...question) {
  const said = ask(...question);
  // V8 does not count this memory, so it is in no hurry to give that of an old one back.
  if (idle?.exports.memory.buffer.byteLength > CORE_KEEPS) {
    idle = null;
    collect();
  }
  return said;
}
function ask(verb, question, steps, stages, { asks, does } = {}) {
  const place = coreAt();
  if (!place) return { why: 'there is no c1-core.wasm' };
  try {
    let core;
    let size;
    const ended = outside((goesOn, most) => {
      // What one still holds from before would be missing for this question.
      const isSmall = idle?.exports.memory.buffer.byteLength < most * SPARE;
      core = isSmall && known.at === place ? idle : begun(place);
      idle = null; // Whatever breaks it off leaves it half done
      let last = -1;
      const before = begins(stages[0]);
      const trace = { steps };
      core.now = {
        traces: [trace],
        asks,
        does,
        goesOn(look, where, bytes) {
          const { behind } = stages[look];
          if (look !== last) begins(behind ?? stages[look]);
          last = look;
          const isGoing = behind ? goesOn.behind(behind, bytes) : goesOn(where, bytes);
          if (!isGoing) trace.isStopped = wasStopped();
          return isGoing;
        },
      };
      try {
        write(core, question);
        size = core.exports.answer(VERBS.indexOf(verb));
      } finally {
        core.now = null;
        begins(before);
      }
    });
    const answer = answerOf(core, size);
    idle = core;
    return size < 0 ? { why: `c1-core: ${answer.toString()}`, ended } : { answer, ended };
  } catch (e) {
    if (e instanceof TooMuch) throw e; // Of whoever asked, while it answered the core
    return { why: `c1-core: ${e.message}` };
  }
}

/** Whether there is a core for a VM that stays open. */
export const hasCore = () => coreAt() !== null;
const NONE = new Uint8Array();
const OTHER = 7; // The last of `TRACES` in core/wasm/src/lib.rs, which more inputs never reach
const FAILS = ['memory', 'time']; // Any other script failed by itself
/**
 * A VM that stays open in a core of its own, `Opened` in core/src/opened.rs. `open`, `ran`, `traced` and `widen` give
 * { run: script } if a script has to run whose text goes to `ran`, { trace: script } if all its steps go to `traced`,
 * and else what was chosen.
 */
export class OpenCore {
  #core = begun(coreAt());
  #traces = []; // By their numbers
  #last = 0;
  /** Whether something broke off in the middle of an answer. Nothing it holds can be trusted then. */
  isBroken = false;
  // `name`: a function of core/wasm/src/lib.rs. `stage`: for whoever waits
  #call(name, bytes, stage, ...how) {
    let size;
    let last = -1;
    const before = begins(stage);
    let why;
    try {
      why = outside((goesOn, _, ended) => {
        this.#core.now = {
          traces: this.#traces,
          goesOn: (look, where, held, trace) => {
            if (look !== last) begins(look ? `${stage} once more` : stage);
            last = look;
            const of = this.#traces[trace];
            const isGoing = goesOn(where, held);
            // What a limit ended says nothing about the next walk. Whoever asked for an end wants nothing more.
            if (!isGoing) Object.assign(of, { ended: ended(), isStopped: wasStopped() });
            else if (!of.isStopped) of.ended = undefined;
            return isGoing;
          },
        };
        write(this.#core, bytes);
        size = this.#core.exports[name](...how);
      });
    } catch (e) {
      this.isBroken = true;
      if (!(e instanceof WebAssembly.RuntimeError || e instanceof RangeError)) throw e;
      throw new Error(`C1 made a fault while ${stage} (${e.message}). Opened again, the VM can be asked as before`, { cause: e }); // prettier-ignore
    } finally {
      this.#core.now = null;
      begins(before);
    }
    const answer = answerOf(this.#core, size).toString();
    if (size < 0) throw why ? new TooMuch(why) : new Error(answer);
    return JSON.parse(answer);
  }
  /** `question`: that of wholeQuestion() in src/core.js */
  open(question, steps) {
    this.#traces = [{ steps }];
    this.#last = 0;
    this.#call('open', question, 'reading the trace');
  }
  /** A place that looks like the dispatcher of a VM, 1 for the one that is used the most, or null */
  place(which) {
    return this.#call('place', NONE, 'looking for the VM', which);
  }
  /** `which`: the place that a person wants, or 0. `position`: the slot with the position in the program, if known */
  choose(which, { canRun = false, position = '' } = {}) {
    return this.#call('choose', Buffer.from(position), 'following the VM', which, canRun ? 1 : 0);
  }
  /** Another recording of the same VM. Says whether it got there. */
  like(question, steps) {
    this.#traces[OTHER] = { steps }; // Only one at a time
    return this.#call('like', question, 'following the other recording', OTHER);
  }
  /** `text`: what the script gave, or null, and then `why`: memory, time or failed */
  ran(text, why) {
    if (text === null) return this.#call('ran', NONE, 'checking the program', FAILS.indexOf(why) + 1 || 3);
    return this.#call('ran', Buffer.from(text), 'checking the program', 0);
  }
  traced(question, steps) {
    this.#traces[++this.#last] = { steps };
    return this.#call('traced', question, 'following more inputs', this.#last);
  }
  widen() {
    return this.#call('widen', NONE, 'choosing more inputs');
  }
  /** A question of core/src/view/asked.rs, such as ['step', 5] */
  ask(...asked) {
    return this.#call('ask', Buffer.from(JSON.stringify(asked)), 'reading the VM');
  }
}
