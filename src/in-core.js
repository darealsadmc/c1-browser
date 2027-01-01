// Runs core/, the part of the analysis that is written in Rust, inside of this thread as WASM: in Node, and in the
// worker of the C1 page, which can start no program. Nothing in here is analysis. Question and answer are bytes, see
// src/core.js. The steps of the trace are handed over in pieces, so a long one is not in memory twice.
import { TooMuch, begins, outside } from './limit.js';
import { Buffer, collect, CORE_KEEPS, coreAt, readCore } from './platform.js';

const VERBS = ['decoders', 'dispatcher', 'follow', 'slice'];
const SPARE = 0.1; // Of what a question may use: what a core may hold before it
const NOWHERE = 2 ** 32 - 1; // For a group of a pattern that found nothing
let known = { at: null, module: null }; // The core that was read last
let idle = null; // One that has nothing to do
let now = null; // What is worked on: { steps, goesOn, asks, does }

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
function begun(at) {
  if (known.at !== at) {
    [known, idle] = [{ at, module: new WebAssembly.Module(readCore(at)) }, null];
  }
  let places = [];
  const read = (from, size, kind) => Buffer.from(exports.memory.buffer, from >>> 0, size >>> 0).toString(kind);
  const { exports } = new WebAssembly.Instance(known.module, {
    c1: {
      read(from, to, size) {
        const [begin, length] = [from >>> 0, size >>> 0];
        new Uint8Array(exports.memory.buffer, to >>> 0, length).set(now.steps.subarray(begin, begin + length));
      },
      goes_on(look, at, step) {
        const part = (at >>> 0) / (now.steps.length || 1);
        const text = `step ${step} of the trace, ${Math.floor(part * 100)} % of it`;
        return now.goesOn(look, { text, part }, exports.memory.buffer.byteLength) ? 1 : 0;
      },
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
        const fields = now.asks({ ...said, isBytes: isBytes === 1, isConstant: isConstant === 1 });
        if (!fields) return -1;
        places = numbersOf(fields);
        return places.length;
      },
      does: (from, size) => now.does(Buffer.from(exports.memory.buffer, from >>> 0, size >>> 0)),
      found(to) {
        new Uint32Array(exports.memory.buffer, to >>> 0, places.length).set(places);
        places = [];
      },
    },
  });
  return exports;
}
/**
 * { answer, ended } of the core to a question, or { why } it gave none. `question`: bytes. `steps`: those of the trace.
 * `stages`: for whoever waits, what each walk through the trace is called, or { behind } for work that comes after
 * them: an end there gives no answer and throws. `ended`: words for where it stopped early. `asks` is asked about each
 * text that is handed out, see followFrom() of src/core.js, and `does` hears what sliceFrom() there explains.
 */
export function askCore(...question) {
  const said = ask(...question);
  // V8 does not count this memory, so it is in no hurry to give that of an old one back.
  if (idle?.memory.buffer.byteLength > CORE_KEEPS) {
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
      const isSmall = idle?.memory.buffer.byteLength < most * SPARE;
      core = isSmall && known.at === place ? idle : begun(place);
      idle = null; // Whatever breaks it off leaves it half done
      let last = -1;
      const before = begins(stages[0]);
      now = {
        steps,
        asks,
        does,
        goesOn(look, where, bytes) {
          const { behind } = stages[look];
          if (look !== last) begins(behind ?? stages[look]);
          last = look;
          return behind ? goesOn.behind(behind, bytes) : goesOn(where, bytes);
        },
      };
      try {
        const at = core.question(question.length) >>> 0;
        new Uint8Array(core.memory.buffer, at, question.length).set(question);
        size = core.answer(VERBS.indexOf(verb));
      } finally {
        now = null;
        begins(before);
      }
    });
    const at = core.answered() >>> 0;
    const answer = Buffer.from(new Uint8Array(core.memory.buffer, at, Math.abs(size)));
    idle = core;
    return size < 0 ? { why: `c1-core: ${answer.toString()}`, ended } : { answer, ended };
  } catch (e) {
    if (e instanceof TooMuch) throw e; // Of whoever asked, while it answered the core
    return { why: `c1-core: ${e.message}` };
  }
}
