// Whether a replay is still at work, read from its recording while that grows.
//
// Most pages have a timer that does nothing. Each time it fires, the recorder writes that code ran, and in a trace its
// steps, for as long as the page is open. So these records alone count as work only
//   - until the page has run as many turns as in the visit: a program can do its work in many small turns, and
//   - while one turn is so long that its steps fill whole blocks.
// Every other record is something that the page read, sent, made or was told, and always counts.
import fs from 'node:fs';
import { Unpacker } from './answers.js';
import { turnsIn } from './order.js';
import { readRecording, RecordingReader } from './recording.js';

const PIECE = 8 << 20;
const BLOCK = 64 * 1024; // kPiece in engine/v8/trace_out.h: a block that is not cut by the end of a turn has this size
const TRACES = new Set(['Steps', 'WasmSteps', 'Calls']);
const RUNS = new Set([...TRACES, 'Turns', 'Run', 'Counts', 'Cause']);
const NETWORK = 9; // CauseType in engine/causes.h

/** How many turns the pages and the workers of a visit ran, from its tape, or null if that does not say it. */
export function turnsOfTape(bytes) {
  const orders = readRecording(bytes).records.filter((r) => r.kind === 'Tape' && r.fields.order);
  if (!orders.length) return null;
  const count = (isWorker) =>
    orders
      .filter(({ fields: f }) => (f.type === 'worker') === isWorker)
      .reduce((n, { fields: f }) => n + turnsIn(f.order), 0);
  return { pages: count(false), workers: count(true) };
}

export class ReplayWork {
  #visit;
  #reader = new RecordingReader();
  #at = 0;
  #threads = new Map(); // "process:stream" -> { isWorker, causes: number -> type, turns }

  /** `visit`: see turnsOfTape(). Without it every record counts. */
  constructor(visit) {
    this.#visit = visit;
  }

  /** Reads what is new in the file. True if the page did something in it. */
  read(file) {
    const { size } = fs.statSync(file);
    if (size === this.#at) return false;
    const fd = fs.openSync(file);
    let isWork = false;
    try {
      while (this.#at < size) {
        const piece = Buffer.alloc(Math.min(PIECE, size - this.#at));
        const got = fs.readSync(fd, piece, 0, piece.length, this.#at);
        if (!got) break;
        this.#at += got;
        if (this.take(this.#reader.feed(piece.subarray(0, got)))) isWork = true;
      }
    } finally {
      fs.closeSync(fd);
    }
    return isWork;
  }

  /** The same for records. All of them are looked at, because the turns are counted. */
  take(records) {
    let isWork = false;
    for (const r of records) {
      const isLong = TRACES.has(r.kind) && r.fields.value?.length >= BLOCK;
      // Before it is counted: the record that ends the turns of the visit is still a part of them.
      isWork ||= !RUNS.has(r.kind) || isLong || this.#isBehind();
      this.#count(r);
    }
    return isWork;
  }

  #isBehind() {
    if (!this.#visit) return true;
    const ran = { pages: 0, workers: 0 };
    let hasWorker = false;
    for (const { isWorker, turns } of this.#threads.values()) {
      ran[isWorker ? 'workers' : 'pages'] += turns;
      hasWorker ||= isWorker;
    }
    // Workers that never began are no reason to wait.
    return ran.pages < this.#visit.pages || (hasWorker && ran.workers < this.#visit.workers);
  }

  // What packTurns() leaves out is not counted either: turns without a known cause, and answers that had arrived.
  #count({ kind, process, stream, fields: f }) {
    if (!['StreamBegin', 'Cause', 'Turns'].includes(kind)) return;
    const at = `${process}:${stream}`;
    let thread = this.#threads.get(at);
    if (!thread) this.#threads.set(at, (thread = { isWorker: false, causes: new Map(), turns: 0 }));
    if (kind === 'StreamBegin') thread.isWorker = f.type === 'worker';
    else if (kind === 'Cause') thread.causes.set(f.task, f.type);
    else if (f.value) {
      const packed = new Unpacker(f.value);
      while (!packed.done) {
        const [cause, count] = [packed.varint(), packed.varint()];
        for (let times = count > 1 ? 2 : 1; times; times--) packed.varint();
        const type = thread.causes.get(cause);
        if (type !== undefined && type !== NETWORK) thread.turns += count;
      }
    }
  }
}
