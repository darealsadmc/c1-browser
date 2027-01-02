// Writes recordings the way the browser does, so that tests can have a page do anything without a browser.
import { MAGIC, recordBytes } from '../src/record-writer.js';

export class Recording {
  #parts = [MAGIC];
  #sequences = new Map();
  #ms = 0;

  // `at` is in milliseconds. Without it every record comes one millisecond after the last.
  add(kind, fields, { process = 7, stream = 1, realm = 1, at = this.#ms + 1 } = {}) {
    this.#ms = Math.max(this.#ms, at);
    const key = `${process}:${stream}`;
    const sequence = this.#sequences.get(key) ?? 0;
    this.#sequences.set(key, sequence + 1);
    const time = Math.round(at * 1e6);
    this.#parts.push(recordBytes({ kind, process, stream, realm, sequence, time, fields }));
    return this;
  }

  // Nothing happens for a while.
  wait(ms) {
    this.#ms += ms;
  }

  /** The number of the last record of a thread. Later records name it. */
  last(process = 7, stream = 1) {
    return this.#sequences.get(`${process}:${stream}`) - 1;
  }

  get bytes() {
    return Buffer.concat(this.#parts);
  }
}

// The same recording as the files the browser makes of a long one. A part never ends inside a record.
export function inParts(bytes, count) {
  const parts = [];
  let [from, at] = [MAGIC.length, MAGIC.length];
  while (at < bytes.length) {
    at += 8 + bytes.readUInt32LE(at);
    if (at < bytes.length && at - from < bytes.length / count) continue;
    parts.push(Buffer.concat([MAGIC, bytes.subarray(from, at)]));
    from = at;
  }
  return parts;
}
