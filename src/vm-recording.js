// Opens a recording that holds every step of V8 (engine/v8/steps.h) and lifts the VM in it.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { decompile } from './decompile.js';
import { explain } from './explain.js';
import { findDispatch, lift } from './lift.js';
import { findRecording } from './opened.js';
import { scriptOf } from './peel.js';
import { RecordingReader } from './recording.js';
import { covers, siteOf } from './sites.js';
import { test } from './verdicts.js';

const PIECE = 8 << 20;
const NEEDED = new Set(['FunctionCode', 'Steps']);
const HOOK = () => process.env.C1_HOOK ?? 'C:/src/c1/hook-test';
const PATIENCE = 60_000;

// Runs a script in the V8 test program, which writes down every step. It has no browser around it and no files.
async function traceOf(source) {
  const program = path.join(HOOK(), 'run.exe');
  if (!fs.existsSync(program)) throw new Error('The V8 test program is not here; scripts/build-v8-hook.js makes it');
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-vm-'));
  const out = path.join(folder, 'trace.c1rec');
  const script = path.join(folder, 'script.js');
  try {
    fs.writeFileSync(script, source);
    const args = [path.join(HOOK(), 'snapshot_blob.bin'), script, `--trace=${out}`, '--steps'];
    // A script that throws has a trace all the same.
    await promisify(execFile)(program, args, { cwd: HOOK(), timeout: PATIENCE }).catch((e) => {
      if (!fs.existsSync(out))
        throw new Error(e.killed ? 'The script ran for too long' : `The script failed: ${e.stdout}`);
    });
    return threadsOf([out], []);
  } finally {
    fs.rmSync(folder, { recursive: true });
  }
}

// The records of each thread that has steps, the one with the most first.
function threadsOf(files, hidden) {
  const threads = new Map();
  const reader = new RecordingReader();
  const take = (r) => {
    if (r.kind === 'RealmBegin' && hidden.length && covers(hidden, siteOf(r.fields.url))) {
      throw new Error('This recording holds a site that is hidden from agents');
    }
    if (!NEEDED.has(r.kind)) return;
    const key = `${r.process}:${r.stream}`;
    if (!threads.has(key)) threads.set(key, { records: [], size: 0 });
    const t = threads.get(key);
    t.records.push(r);
    if (r.kind === 'Steps') t.size += r.fields.value.length;
  };
  for (const [n, file] of files.entries()) {
    if (n) reader.nextPart();
    const fd = fs.openSync(file);
    try {
      for (;;) {
        const piece = Buffer.alloc(PIECE);
        const size = fs.readSync(fd, piece, 0, PIECE, null);
        if (!size) break;
        reader.feed(piece.subarray(0, size)).forEach(take);
      }
    } finally {
      fs.closeSync(fd);
    }
  }
  const found = [...threads.values()].filter((t) => t.size).sort((a, b) => b.size - a.size);
  if (!found.length)
    throw new Error('This recording has no steps of V8. Only a trace has them, not a recording of browsing');
  return found.map((t) => t.records);
}

// One VM of a trace: what was lifted, what explains it, and the code of each run.
class TracedVm {
  #codes = new Map();
  #like = null;
  constructor(records, which) {
    this.records = records;
    const dispatch = findDispatch(records, { which });
    if (!dispatch) throw new Error(which > 1 ? `There is no dispatcher ${which}` : 'No place was found where a number read from memory picks the code that runs next'); // prettier-ignore
    this.lifted = lift(records, { dispatch });
    if (!this.lifted.steps.length) throw new Error('The dispatcher was found, but no instruction could be cut out');
    this.explained = explain(this.lifted);
  }
  get runs() {
    return this.lifted.runs.length;
  }
  // `run` counts from 1. With another recording of the same VM, its constants can be told from its inputs.
  code(run, other = null) {
    if (run > this.runs) throw new Error(`The VM ran ${this.runs} times`);
    const key = `${run} ${other ? 'both' : ''}`;
    if (other !== this.other) this.#codes.clear();
    this.other = other;
    const others = other ? [this.like(other)] : [];
    if (!this.#codes.has(key)) this.#codes.set(key, decompile(this.lifted, this.explained, { run: run - 1, others }));
    return this.#codes.get(key);
  }
  // Another recording, lifted with the names of this one.
  like(other) {
    if (this.#like?.other !== other) this.#like = { other, lifted: lift(other, { like: this.lifted }) };
    return this.#like.lifted;
  }
  // The code of a run as a script, if that code is an interpreter with a program of its own.
  inner(run) {
    const made = this.code(run);
    if (!made.isInterpreter) throw new Error('The program of this VM is no VM itself');
    const { source, unknown } = scriptOf(made, this.lifted.globals);
    if (unknown.length) throw new Error(`Not in the recording, so the inner VM cannot run: ${unknown.slice(0, 5).join('; ')}`); // prettier-ignore
    return source;
  }
  testOn(other) {
    return test(this.explained, this.lifted, [this.like(other)]);
  }
}

// `hidden()` are the sites an agent may not see. What was opened last stays in memory.
export function vmOpener(store, hidden = () => []) {
  let last = null;
  const recordsOf = async (source, thread) => {
    const isScript = /\.[cm]?js$/.test(source) && fs.existsSync(source);
    const threads = isScript
      ? await traceOf(fs.readFileSync(source))
      : threadsOf(findRecording(store, source).files, hidden());
    if (!threads[thread - 1]) throw new Error(`Only ${threads.length} threads have steps`);
    return { records: threads[thread - 1], threads: threads.length };
  };
  const stamp = (source) => (fs.existsSync(source) ? fs.statSync(source).mtimeMs : 0);
  // `layer` 2 is the VM that the program of the first one is, and so on; `run` says which run of it.
  const open = async (source, { dispatcher = 1, thread = 1, layer = 1, run = 1 } = {}) => {
    const outer = layer > 1 ? run : 0;
    const key = JSON.stringify([source, stamp(source), dispatcher, thread, layer, outer, hidden()]);
    if (last?.key !== key) {
      const { records, threads } = await recordsOf(source, thread);
      let vm = new TracedVm(records, dispatcher);
      for (let n = 1; n < layer; n++) {
        const [inner] = await traceOf(vm.inner(n === 1 ? run : 1));
        vm = new TracedVm(inner);
      }
      last = { key, vm: Object.assign(vm, { threads }) };
    }
    return last.vm;
  };
  return open;
}
