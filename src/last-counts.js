// The last numbers of the engine's counters. An ApiCall record says how often its API and its line were called by
// then, at the
// 1st, 2nd, 4th, 8th... call. In newer recordings Counts records say the rest within a second, so the numbers of a
// thread are
// exact once it has said everything. docs/RECORDING.md, "API calls".
import { Unpacker } from './answers.js';

const COUNTS = 1; // In the flags of StreamBegin: this thread writes Counts.

const pairs = (bytes) => {
  const out = [];
  if (!bytes) return out;
  for (const from = new Unpacker(bytes); !from.done;) out.push([from.varint(), from.varint()]);
  return out;
};

class Thread {
  names = new Map(); // By number of the record that named it, what is counted: { api, name, group }
  lines = new Map(); // By number of the record, how often its line has done this by now
  realms = new Map(); // By realm and API, how often it was called by now
  apis = new Map(); // By API, its calls in all realms: { told, least, where }
}

export class LastCounts {
  #threads = new Map();
  // Processes whose numbers stay least numbers, and why: old, ended or lost.
  least = new Map();
  // By process, the names of what it can have called more often than it could say. A call is written at once when it is
  // the 1st, 2nd, 4th, 8th... of its thread, so after 1, 3 or 7 calls one more would be known.
  untold = new Map();

  begin(thread, process, flags) {
    if (flags & COUNTS) this.#threads.set(thread, new Thread());
    else this.least.set(process, 'old');
  }
  knows(thread) {
    return this.#threads.has(thread);
  }

  // An ApiCall record. Returns how many calls of its line it adds to those that were told before.
  call(thread, { sequence, count, before = 0, total }, counted, where) {
    const t = this.#threads.get(thread);
    const { api } = counted;
    const of = t.apis.get(api) ?? { told: 0, counted };
    t.names.set(sequence, of.counted);
    t.apis.set(api, Object.assign(of, { least: total, where }));
    if (count === undefined) return undefined;
    t.lines.set(sequence, count);
    return count - before;
  }

  // A Counts record: { calls: [{ counted, n }], lines: [{ sequence, n }] }, only what is new. What it names can be in
  // a part of the
  // recording that was removed.
  counts(thread, realm, { total, count }) {
    const t = this.#threads.get(thread);
    const out = { calls: [], lines: [] };
    if (!t) return out;
    for (const [sequence, now] of pairs(total)) {
      const counted = t.names.get(sequence);
      if (!counted) continue;
      const key = `${realm}:${counted.api}`;
      const n = now - (t.realms.get(key) ?? 0);
      t.realms.set(key, now);
      t.apis.get(counted.api).told += n;
      out.calls.push({ counted, n });
    }
    for (const [sequence, now] of pairs(count)) {
      if (!t.lines.has(sequence)) continue;
      out.lines.push({ sequence, n: now - t.lines.get(sequence) });
      t.lines.set(sequence, now);
    }
    return out;
  }

  // The thread is over, or nothing more comes. What ApiCall records say beyond the last Counts is still true:
  // [{ counted, n, where }].
  end(thread) {
    const t = this.#threads.get(thread);
    this.#threads.delete(thread);
    if (!t) return [];
    const process = Number(thread.split(':')[0]);
    if (!this.untold.has(process)) this.untold.set(process, new Set());
    for (const { counted, told, least } of t.apis.values()) {
      if (!Number.isInteger(Math.log2(Math.max(told, least) + 1))) this.untold.get(process).add(counted.name);
    }
    return [...t.apis.values()]
      .filter((of) => of.least > of.told)
      .map(({ counted, least, told, where }) => ({ counted, n: least - told, where }));
  }
  // The process is gone. `counting` is how many of its threads had counted calls that they could not write any more.
  gone(process, { counting = 0, lost = 0 }) {
    if (lost) this.least.set(process, 'lost');
    else if (counting) this.least.set(process, 'ended');
    return [...this.#threads.keys()].filter((t) => t.startsWith(`${process}:`)).flatMap((t) => this.end(t));
  }
  // The recording is over while these still ran.
  rest() {
    return [...this.#threads.keys()].flatMap((t) => this.end(t));
  }
}
