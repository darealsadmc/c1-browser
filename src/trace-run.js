// Runs a recorded session once more with V8's interpreter hook on, for chosen scripts or functions. The replay gives
// the page every answer it got before, so it does the same again; only this time everything it does inside is written
// as well. docs/TRACER.md has the levels.
import fs from 'node:fs';
import { capture } from './capture.js';
import { Buffer } from './platform.js';
import { readRecording } from './recording.js';
import { Store } from './store.js';

export const LEVELS = ['calls', 'calls+natives', 'steps', 'accesses', 'program', 'wasm'];
const SECONDS = 120;
const QUIET = 4000; // How long nothing may happen before the replay counts as over, in ms. The interpreter is slow.

// How the engine finds a script again in another run: its length and FNV-1a of its text, or of a WASM module's bytes.
export function scriptKey(source) {
  let hash = 2166136261;
  const units =
    typeof source === 'string' ? Array.from({ length: source.length }, (_, i) => source.charCodeAt(i)) : source;
  for (const unit of units) hash = Math.imul(hash ^ unit, 16777619);
  return `${units.length}.${hash >>> 0}`;
}

// `parts`: [{ source, start, end }], functions that begin from `start` to before `end`; for WASM these are numbers of
// functions. No part means everything.
// `fetch`: { start, offset }, the function and the bytecode that reads the instructions of a VM.
export function traceSwitch({ level = 'calls', parts = [], fetch, megabytes, made }) {
  if (!LEVELS.includes(level)) throw new Error(`A trace is one of ${LEVELS.join(', ')}`);
  const rules = [
    `level=${level}`,
    ...(megabytes ? [`max=${megabytes}`] : []),
    ...(fetch ? [`fetch=${fetch.start}.${fetch.offset}`] : []),
    ...(made ? ['made=1'] : []),
    ...parts.map(
      ({ source, start, end }) => `script=${scriptKey(source)}${end === undefined ? '' : `.${start}.${end}`}`,
    ),
  ];
  return `--c1-trace=${rules.join(';')}`;
}

// What the browser adds for V8 by itself (brave_content_browser_client.cc), for a replay that has flags of its own.
const FLAGS = [
  '--no-sparkplug',
  '--no-maglev',
  '--no-turbofan',
  '--no-flush-bytecode',
  '--no-enable-lazy-source-positions',
];
const WASM_FLAGS = ['--trace-wasm', '--trace-wasm-memory', '--no-wasm-tier-up'];

// The recording of that replay, its bytes, how well it went (`replay`, see replay.js), and `traced`: what the hook
// found of the chosen parts.
export async function traceRun(store, id, want, { seconds = SECONDS } = {}) {
  const room = Store.temporary();
  try {
    const copy = room.instance(store.copyInstance(id, room));
    let bytes = Buffer.alloc(0);
    const made = await capture(room, copy.url, {
      headless: true,
      replay: copy,
      args: [traceSwitch(want)],
      flags: want.level === 'wasm' ? [...FLAGS, ...WASM_FLAGS] : FLAGS,
      idle: QUIET,
      timeout: seconds * 1000,
      recorded: (file) => {
        bytes = fs.readFileSync(file);
      },
    });
    const recording = readRecording(bytes);
    const traced = recording.records.filter((r) => r.kind === 'Traced');
    if (traced.some((r) => !r.fields.result)) throw new Error('V8 would not start the trace');
    return { recording, bytes, traced, replay: JSON.parse(room.instance(made).config).replay };
  } finally {
    room.remove();
  }
}
