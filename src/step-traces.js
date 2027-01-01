// Where the steps of V8 come from: a trace on disk, a script that is run for it, or a script of a recorded session.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NOT_RECORDED, sayBuild } from './build.js';
import { findRecording } from './opened.js';
import { during } from './limit.js';
import { recordBytes } from './record-writer.js';
import { RecordingReader } from './recording.js';
import { pieces } from './replay.js';
import { resultOf, runFile } from './run-script.js';
import { Threads } from './step-threads.js';
import { traceRoom } from './trace-room.js';
import { runNotes, traceRun, unreached } from './trace-run.js';

const MEGABYTE = 1 << 20;
const RUNS = 'the script runs, with every step written down';
const HELD = 112; // Megabytes of steps. The ring in engine/v8/run.cc has 128, and all other records lie in it as well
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
  // Below the error stands where it was thrown.
  const [, line, column, made] = [...printed.matchAll(/^at (\d{1,9}):(\d{1,9})( of made code)?\r?$/gm)].at(-1) ?? [];
  const place = line ? ` at line ${line}, column ${column}${made ? ' of code that it made' : ''}` : '';
  return `The script threw an error${place} and did not come to its end: ${what}${hint}`;
}

/** What an ended process says of itself, for one that printed nothing: its signal or its exit code. */
export function reasonOf({ stdout, signal, code }) {
  if (stdout?.trim()) return stdout.trim();
  // Windows gives errors of its own as large numbers, 0xc0000142.
  const number = code > 0xffff ? `0x${code.toString(16)}` : code;
  return `the V8 test program ended without a word, ${signal ? `by ${signal}` : `with the exit code ${number}`}`;
}
const tooMuch = (megabytes) => `it asked for more than the ${megabytes} MB that the V8 test program may have here`;

// Runs a script in the V8 test program, which writes down every step. It has no browser around it and no files.
// `fetch`: the bytecode that reads the VM's program, which then is in the trace as a whole.
// `most`: how many bytes the trace may have. Without it as many as there is room for. `keep`: a file that gets the
// recording as well. `before`: a script that runs first and is not in the trace, as on a page of which one script was
// chosen. `isModule`: it can export and wait, and import nothing.
export async function traceOf(source, fetch, most, keep, { isWhole = false, before, isModule = false } = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-vm-'));
  const out = path.join(folder, 'trace.c1rec');
  const script = path.join(folder, 'script.js');
  const { megabytes, why, memory } = traceRoom(folder, { held: HELD });
  try {
    fs.writeFileSync(script, source);
    const args = [`--trace=${out}`, isWhole ? '--steps=all' : '--steps'];
    if (isModule) args.push('--module');
    if (fetch) args.push(`--fetch=${fetch.start}.${fetch.offset}`);
    if (before) {
      const first = path.join(folder, 'before.js');
      fs.writeFileSync(first, before);
      args.push(`--setup=${first}`);
    }
    args.push(`--max=${most ?? megabytes * MEGABYTE}`);
    // A script that throws has a trace all the same.
    let threw = null;
    const how = { args, megabytes: memory, timeout: PATIENCE };
    const ran = await during(RUNS, (signal) => runFile(script, { ...how, signal })).catch((e) => {
      if (e.name === 'AbortError') throw new Error('Stopped while the script ran, before anything of it was read');
      // What the clock cut off is another trace on another day.
      if (e.killed) throw new Error('The script ran for too long');
      if (e.isFull === undefined) throw e;
      if (!fs.existsSync(out)) throw new Error(`The script ${e.isFull ? `ended early: ${tooMuch(memory)}` : `failed: ${reasonOf(e)}`}`); // prettier-ignore
      threw = threwNote(e.stdout);
      return e;
    });
    const full = ran.isFull ? `The script was refused memory, so it may have done something else: ${tooMuch(memory)}` : null; // prettier-ignore
    // For texts that the steps hold only the beginning of, see src/long-texts.js.
    const compiled = { kind: 'ScriptCompiled', fields: { source } };
    if (keep) keepWithSource(out, keep, source);
    if (threw && !hasSteps(out)) throw new Error(threw); // It could not even be compiled
    const threads = threadsOf([out], [], most ? undefined : why);
    return Object.assign(
      threads.map((records) => [...records, compiled]),
      { notes: [full, threw, ...threads.notes].filter(Boolean), browser: 'none, the V8 test program' },
    );
  } finally {
    // A program that was ended holds its files a little longer, and rmSync() does not wait for that.
    await fs.promises.rm(folder, { recursive: true, maxRetries: 10, retryDelay: 50 });
  }
}

function hasSteps(file) {
  const reader = new RecordingReader();
  for (const { bytes } of pieces(file))
    if (reader.feed(bytes).some((r) => r.kind === 'Steps' && r.fields.value.length)) return true;
  return false;
}

// The test program writes no source. A browser does, and what reads the file needs it: for long texts, and to know the
// script again.
function keepWithSource(from, to, source) {
  const reader = new RecordingReader();
  const last = new Map(); // Stream -> number of its last record
  let code;
  for (const { bytes } of pieces(from))
    for (const r of reader.feed(bytes)) {
      if (r.kind === 'FunctionCode') code ??= r;
      last.set(r.stream, r.sequence);
    }
  const { process: pid, stream, realm, time, fields } = code;
  const sequence = last.get(stream) + 1;
  const place = { script: fields.script, type: 0, url: '', line: 0, column: 0 };
  const record = { kind: 'ScriptCompiled', process: pid, stream, realm, time, sequence, fields: { ...place, source } };
  fs.copyFileSync(from, to);
  fs.appendFileSync(to, recordBytes(record));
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
  const { memory: megabytes } = traceRoom(os.tmpdir());
  return resultOf(text, {}, { megabytes, patience: PATIENCE, largest: LARGEST });
}

// A script of a recorded session, in an offline replay of that session with every step of V8 written down.
async function replayOf(store, { instance, script, isAll, hidden, keep, until }, fetch) {
  const source = storedScript(store, { instance, script });
  const chosen = isAll ? {} : { parts: [{ source }], follow: script };
  const want = { level: 'steps', fetch, ...chosen };
  const run = await during(RUNS, () => traceRun(store, instance, want, { keep, until }));
  const { isCut, isMet } = run;
  if (!run.traced.length) throw Object.assign(new Error(unreached(run)), { isCut });
  const threads = new Threads(hidden, run.room);
  run.recording.records.forEach((r) => threads.take(r));
  const found = threads.sorted();
  found.notes.unshift(...runNotes(run, `The name ${instance}:${script}:all`));
  return Object.assign(found, { browser: sayBuild(run.replay?.builds?.replayed), isCut, isMet });
}
function threadsOf(files, hidden, room) {
  const threads = new Threads(hidden, room);
  const reader = new RecordingReader();
  for (const { bytes, part } of pieces(files)) {
    if (part) reader.nextPart();
    reader.feed(bytes).forEach((r) => threads.take(r));
  }
  return Object.assign(threads.sorted(), { browser: NOT_RECORDED });
}

// What a person or an agent names: `12:3` is script 3 of session 12 with all that it made, `12:3:all` watches every
// script of the page, a path ending in .js a script, everything else a
// recording. `trace(fetch)` gives the records of every thread, the one with the most steps first; `source()` the text
// of the script, if it is one; `isRecorded`: it cannot run again. `alone` waits until no other browser of ours runs.
// `keep`: a file for the recording of the last run. `until`: the request that a replay runs for, see traceRun().
export function sourceOf(store, name, { hidden = [], alone = (job) => job(), keep, until } = {}) {
  const [, instance, script, all] = /^(\d+):(\d+)(:all)?$/.exec(name) ?? [];
  if (script) {
    const about = { instance: Number(instance), script: Number(script), isAll: Boolean(all), hidden, keep, until };
    return { trace: (fetch) => alone(() => replayOf(store, about, fetch)), source: () => storedScript(store, about) };
  }
  if (/\.[cm]?js$/.test(name) && fs.existsSync(name)) {
    const source = () => fs.readFileSync(name, 'utf8');
    const isModule = name.endsWith('.mjs');
    return { trace: (fetch) => traceOf(source(), fetch, undefined, keep, { isModule }), source };
  }
  return { trace: async () => threadsOf(findRecording(store, name).files, hidden), isRecorded: true };
}
