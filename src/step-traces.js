// Where the steps of V8 come from: a trace on disk, a script that is run for it, or a script of a recorded session.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { endsEarly } from './call-trace.js';
import { findRecording } from './opened.js';
import { RecordingReader } from './recording.js';
import { covers, siteOf } from './sites.js';
import { traceRun } from './trace-run.js';

const PIECE = 8 << 20;
const NEEDED = new Set(['FunctionCode', 'Steps', 'ContextNames', 'Program', 'ScriptCompiled']);
const HOOK = () => process.env.C1_HOOK ?? 'C:/src/c1/hook-test';
const PATIENCE = 60_000;
const LARGEST = 1 << 28; // Characters the test program may print
const MEGABYTES = 200; // For each thread of a page. A step takes about 3 bytes

// Runs a script in the V8 test program, which writes down every step. It has no browser around it and no files.
// `fetch`: the bytecode that reads the VM's program, which then is in the trace as a whole.
// `most`: how many bytes the trace may have. Without it the program's own limit holds.
export async function traceOf(source, fetch, most) {
  const program = path.join(HOOK(), 'run.exe');
  if (!fs.existsSync(program)) throw new Error('The V8 test program is not here; scripts/build-v8-hook.js makes it');
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-vm-'));
  const out = path.join(folder, 'trace.c1rec');
  const script = path.join(folder, 'script.js');
  try {
    fs.writeFileSync(script, source);
    const args = [path.join(HOOK(), 'snapshot_blob.bin'), script, `--trace=${out}`, '--steps'];
    if (fetch) args.push(`--fetch=${fetch.start}.${fetch.offset}`);
    if (most) args.push(`--max=${most}`);
    // A script that throws has a trace all the same.
    await promisify(execFile)(program, args, { cwd: HOOK(), timeout: PATIENCE }).catch((e) => {
      if (!fs.existsSync(out))
        throw new Error(e.killed ? 'The script ran for too long' : `The script failed: ${e.stdout}`);
    });
    // For texts that the steps hold only the beginning of, see src/long-texts.js.
    const compiled = { kind: 'ScriptCompiled', fields: { source } };
    const threads = threadsOf([out], []);
    return Object.assign(
      threads.map((records) => [...records, compiled]),
      { notes: threads.notes },
    );
  } finally {
    fs.rmSync(folder, { recursive: true });
  }
}

function storedScript(store, { instance, script }) {
  const [row] = store.all('SELECT hash FROM scripts WHERE id=? AND instance=?', script, instance);
  if (!row) throw new Error(`Session ${instance} has no script ${script}`);
  return store.get(row.hash).toString();
}
// Runs functions of a script in the V8 test program: `calls` is a list of { name, key }, the key being the arguments
// as JSON. Gives a list of the texts they returned, null for anything else, or null when the program failed.
export async function runParts(program, calls) {
  const list = calls.map(({ name, key }) => `() => ${name}(...${key})`);
  const escaped = (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`;
  const text = `${program}\n;(() => {
    const texts = [${list}].map((f) => { try { const v = f(); return typeof v === 'string' ? v : null; } catch { return null; } });
    return JSON.stringify(texts).replace(/[^ -~]/g, ${escaped});
  })()`;
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-parts-'));
  try {
    const script = path.join(folder, 'script.js');
    fs.writeFileSync(script, text);
    const args = [path.join(HOOK(), 'snapshot_blob.bin'), script];
    const { stdout } = await promisify(execFile)(path.join(HOOK(), 'run.exe'), args, {
      cwd: HOOK(),
      timeout: PATIENCE,
      maxBuffer: LARGEST,
    });
    return JSON.parse(/^result (.*?)\r?$/m.exec(stdout)[1]);
  } catch {
    return null;
  } finally {
    fs.rmSync(folder, { recursive: true });
  }
}

// A script of a recorded session, in an offline replay of that session with every step of V8 written down.
async function replayOf(store, { instance, script, hidden }, fetch) {
  const source = storedScript(store, { instance, script });
  const want = { level: 'steps', parts: [{ source }], megabytes: MEGABYTES, fetch };
  const { recording, traced, replay } = await traceRun(store, instance, want);
  if (!traced.length) throw new Error('The replay did not reach this script');
  const threads = new Threads(hidden);
  recording.records.forEach((r) => threads.take(r));
  const notes = [
    ...(replay && !replay.same ? ['the replay left the recorded way, so this may not be what ran then'] : []),
  ];
  const found = threads.sorted();
  found.notes.unshift(...notes);
  return found;
}
// Said with everything that is read out of such a trace, so that nobody takes a part for the whole.
const ENDS_EARLY =
  'the trace reached the length it may have and ends there: everything here is at least, and what ran later is missing';
// The records of each thread that has steps, the one with the most first. `notes` says what is wrong with them.
class Threads {
  #threads = new Map();
  constructor(hidden) {
    this.hidden = hidden;
  }
  take(r) {
    if (r.kind === 'RealmBegin' && this.hidden.length && covers(this.hidden, siteOf(r.fields.url))) {
      throw new Error('This recording holds a site that is hidden from agents');
    }
    if (!NEEDED.has(r.kind)) return;
    const key = `${r.process}:${r.stream}`;
    if (!this.#threads.has(key)) this.#threads.set(key, { records: [], size: 0 });
    const t = this.#threads.get(key);
    t.records.push(r);
    if (r.kind === 'Steps') t.size += r.fields.value.length;
  }
  sorted() {
    const found = [...this.#threads.values()].filter((t) => t.size).sort((a, b) => b.size - a.size);
    if (!found.length)
      throw new Error(
        'This recording has no steps of V8. Name a script of it as well, and it runs again offline with every step written down. payload names the script that made a request, scripts lists them all',
      );
    const isCut = found.some(({ records }) => endsEarly(records));
    return Object.assign(
      found.map((t) => t.records),
      { notes: isCut ? [ENDS_EARLY] : [] },
    );
  }
}
function threadsOf(files, hidden) {
  const threads = new Threads(hidden);
  const reader = new RecordingReader();
  for (const [n, file] of files.entries()) {
    if (n) reader.nextPart();
    const fd = fs.openSync(file);
    try {
      for (;;) {
        const piece = Buffer.alloc(PIECE);
        const size = fs.readSync(fd, piece, 0, PIECE, null);
        if (!size) break;
        reader.feed(piece.subarray(0, size)).forEach((r) => threads.take(r));
      }
    } finally {
      fs.closeSync(fd);
    }
  }
  return threads.sorted();
}

// What a person or an agent names: `12:3` is script 3 of session 12, a path ending in .js a script, everything else a
// recording. `trace(fetch)` gives the records of every thread, the one with the most steps first; `source()` the text
// of the script, if it is one; `isRecorded`: it cannot run again. `alone` waits until no other browser of ours runs.
export function sourceOf(store, name, { hidden = [], alone = (job) => job() } = {}) {
  const [, instance, script] = /^(\d+):(\d+)$/.exec(name) ?? [];
  if (script) {
    const about = { instance: Number(instance), script: Number(script), hidden };
    return { trace: (fetch) => alone(() => replayOf(store, about, fetch)), source: () => storedScript(store, about) };
  }
  if (/\.[cm]?js$/.test(name) && fs.existsSync(name)) {
    const source = () => fs.readFileSync(name, 'utf8');
    return { trace: (fetch) => traceOf(source(), fetch), source };
  }
  return { trace: async () => threadsOf(findRecording(store, name).files, hidden), isRecorded: true };
}
