// Runs core/, the part of the analysis that is written in Rust, inside of this thread as WASM: in Node, and in the
// worker of the C1 page, which can start no program. Nothing in here is analysis. Question and answer are bytes, see
// src/core.js. The steps of the trace are handed over in pieces, so a long one is not in memory twice.
import { begins, outside } from './limit.js';
import { Buffer, collect, CORE_KEEPS, coreAt, readCore } from './platform.js';

const VERBS = ['decoders', 'dispatcher'];
let known = { at: null, module: null }; // The core that was read last
let idle = null; // One that has nothing to do
let now = null; // What is worked on: { steps, goesOn }

function begun(at) {
  if (known.at !== at) {
    [known, idle] = [{ at, module: new WebAssembly.Module(readCore(at)) }, null];
  }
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
    },
  });
  return exports;
}
/**
 * { answer, ended } of the core to a question, or { why } it gave none. `question`: bytes. `steps`: those of the trace.
 * `stages`: for whoever waits, what each walk through the trace is called. `ended`: words for where it stopped early.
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
function ask(verb, question, steps, stages) {
  const place = coreAt();
  if (!place) return { why: 'there is no c1-core.wasm' };
  try {
    const core = idle && known.at === place ? idle : begun(place);
    idle = null; // Whatever breaks it off leaves it half done
    let size;
    const ended = outside((goesOn) => {
      let last = -1;
      const before = begins(stages[0]);
      now = {
        steps,
        goesOn(look, where, bytes) {
          if (look !== last) begins(stages[(last = look)]);
          return goesOn(where, bytes);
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
    return { why: `c1-core: ${e.message}` };
  }
}
