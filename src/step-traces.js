// Where the steps of V8 come from: a trace on disk, a script that is run for it, or a script of a recorded session.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { NOT_RECORDED, sayBuild } from './build.js';
import { findRecording } from './opened.js';
import { during } from './limit.js';
import { recordBytes } from './record-writer.js';
import { readRecording, RecordingReader } from './recording.js';
import { leftNote } from './replay.js';
import { NO_MEMORY } from './run-script.js';
import { Threads } from './step-threads.js';
import { traceRoom } from './trace-room.js';
import { madeNotes, traceRun, unreached } from './trace-run.js';

const MEGABYTE = 1 << 20;
const PIECE = 8 * MEGABYTE;
const RUNS = 'the script runs, with every step written down';
const HOOK = () => process.env.C1_HOOK ?? 'C:/src/c1/hook-test-engine';
const PATIENCE = 600_000; // Milliseconds, only for a script that never ends
const LARGEST = 1 << 28; // Characters the test program may print

// V8's own words with a name in them. The script can throw any other text, and an agent reads this note.
const PLAIN =
  /^(?:[\w$.]{1,60} is not (?:defined|a function|a constructor)|Cannot read properties of (?:undefined|null) \(reading '[\w$]{1,60}'\))$/;

/** Why the script ended early, from what the V8 test program printed, or null: it has no page around it. */
export function threwNote(printed) {
  const [, thrown] = /^threw (.*?)\r?$/m.exec(printed ?? '') ?? [];
  if (thrown === undefined) return null;
  const [, kind, message] = /^(\w{0,40}Error): (.*)$/.exec(thrown) ?? [];
  const what = PLAIN.test(message) ? `${kind}: ${message}` : (kind ?? 'something that is no error');
  const isMissing = kind === 'ReferenceError' && PLAIN.test(message);
  const hint = isMissing ? '. It ran in V8 alone, without what a page has' : '';
  return `The script threw an error and did not come to its end: ${what}${hint}`;
}

// Runs a script in the V8 test program, which writes down every step. It has no browser around it and no files.
// `fetch`: the bytecode that reads the VM's program, which then is in the trace as a whole.
// `most`: how many bytes the trace may have. Without it as many as there is room for. `keep`: a file that gets the
// recording as well.
export async function traceOf(source, fetch, most, keep, { isWhole = false } = {}) {
  const program = path.join(HOOK(), 'run.exe');
  if (!fs.existsSync(program)) throw new Error('The V8 test program is not here; scripts/build-v8-hook.js makes it');
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-vm-'));
  const out = path.join(folder, 'trace.c1rec');
  const script = path.join(folder, 'script.js');
  const { megabytes, why } = most ? {} : traceRoom(folder);
  try {
    fs.writeFileSync(script, source);
    const args = [
      path.join(HOOK(), 'snapshot_blob.bin'),
      script,
      `--trace=${out}`,
      isWhole ? '--steps=all' : '--steps',
    ];
    if (fetch) args.push(`--fetch=${fetch.start}.${fetch.offset}`);
    args.push(`--max=${most ?? megabytes * MEGABYTE}`);
    // A script that throws has a trace all the same.
    let threw = null;
    const how = { cwd: HOOK(), timeout: PATIENCE };
    await during(RUNS, (signal) => promisify(execFile)(program, args, { ...how, signal })).catch((e) => {
      if (e.name === 'AbortError') throw new Error('Stopped while the script ran, before anything of it was read');
      // What the clock cut off is another trace on another day.
      if (e.killed) throw new Error('The script ran for too long');
      if (e.code === NO_MEMORY) throw new Error('The script needed more memory than the V8 test program may take');
      if (!fs.existsSync(out)) throw new Error(`The script failed: ${e.stdout}`);
      threw = threwNote(e.stdout);
    });
    // For texts that the steps hold only the beginning of, see src/long-texts.js.
    const compiled = { kind: 'ScriptCompiled', fields: { source } };
    if (keep) fs.writeFileSync(keep, withSource(fs.readFileSync(out), source));
    const threads = threadsOf([out], [], why);
    return Object.assign(
      threads.map((records) => [...records, compiled]),
      { notes: [threw, ...threads.notes].filter(Boolean), browser: 'none, the V8 test program' },
    );
  } finally {
    fs.rmSync(folder, { recursive: true });
  }
}

// The test program writes no source. A browser does, and what reads the file needs it: for long texts, and to know the
// script again.
function withSource(bytes, source) {
  const { records } = readRecording(bytes);
  const { process: pid, stream, realm, time, fields } = records.find((r) => r.kind === 'FunctionCode');
  const sequence = records.reduce((n, r) => Math.max(n, r.stream === stream ? r.sequence : 0), 0) + 1;
  const place = { script: fields.script, type: 0, url: '', line: 0, column: 0 };
  const record = { kind: 'ScriptCompiled', process: pid, stream, realm, time, sequence, fields: { ...place, source } };
  return Buffer.concat([bytes, recordBytes(record)]);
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
async function replayOf(store, { instance, script, isAll, hidden, keep }, fetch) {
  const source = storedScript(store, { instance, script });
  const chosen = isAll ? {} : { parts: [{ source }], follow: script };
  const { megabytes, why } = traceRoom(os.tmpdir()); // For each thread of the page
  const want = { level: 'steps', megabytes, fetch, ...chosen };
  const { recording, bytes, traced, late, replay, made, killed } = await during(RUNS, () =>
    traceRun(store, instance, want),
  );
  if (!traced.length) throw new Error(unreached({ late, replay, killed }));
  if (keep) fs.writeFileSync(keep, bytes);
  const threads = new Threads(hidden, why);
  recording.records.forEach((r) => threads.take(r));
  const left = leftNote(replay);
  const notes = [killed, left, ...(made ? madeNotes(made, `The name ${instance}:${script}:all`) : [])].filter(Boolean);
  const found = threads.sorted();
  found.notes.unshift(...notes);
  return Object.assign(found, { browser: sayBuild(replay?.builds?.replayed) });
}
function threadsOf(files, hidden, room) {
  const threads = new Threads(hidden, room);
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
  return Object.assign(threads.sorted(), { browser: NOT_RECORDED });
}

// What a person or an agent names: `12:3` is script 3 of session 12 with all that it made, `12:3:all` watches every
// script of the page, a path ending in .js a script, everything else a
// recording. `trace(fetch)` gives the records of every thread, the one with the most steps first; `source()` the text
// of the script, if it is one; `isRecorded`: it cannot run again. `alone` waits until no other browser of ours runs.
// `keep`: a file for the recording of the last run.
export function sourceOf(store, name, { hidden = [], alone = (job) => job(), keep } = {}) {
  const [, instance, script, all] = /^(\d+):(\d+)(:all)?$/.exec(name) ?? [];
  if (script) {
    const about = { instance: Number(instance), script: Number(script), isAll: Boolean(all), hidden, keep };
    return { trace: (fetch) => alone(() => replayOf(store, about, fetch)), source: () => storedScript(store, about) };
  }
  if (/\.[cm]?js$/.test(name) && fs.existsSync(name)) {
    const source = () => fs.readFileSync(name, 'utf8');
    return { trace: (fetch) => traceOf(source(), fetch, undefined, keep), source };
  }
  return { trace: async () => threadsOf(findRecording(store, name).files, hidden), isRecorded: true };
}
