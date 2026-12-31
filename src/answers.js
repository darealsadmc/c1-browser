// The packed answers of engine/answers.h: every answer a page got from the APIs that depend on the moment, on chance or
// on the computer. docs/REPLAY.md describes the format.
import { Buffer } from './platform.js';

export const ANSWER = {
  undefined: 0,
  null: 1,
  false: 2,
  true: 3,
  number: 4,
  integer: 5,
  latin1: 6,
  utf16: 7,
  bytes: 8,
  json: 9,
  known: 10,
  object: 11,
  threw: 12,
  notKept: 13,
  digest: 14,
};
const NAMES = Object.fromEntries(Object.entries(ANSWER).map(([name, n]) => [n, name]));
const hasText = (kind) => kind >= ANSWER.latin1 && kind <= ANSWER.json;

// The same API is written in several ways: by events, by the tape and by people.
export const plainName = (api) =>
  api
    .toLowerCase()
    .replace('.get ', '.')
    .replace(/^window\./, '');

// As events and rules write it: the tape says "Navigator.get language".
export const spokenName = (api) => api.replace('.get ', '.');

// What a text answer means. Bytes stay bytes.
export const textOf = (kind, bytes) =>
  kind === ANSWER.latin1 ? bytes.toString('latin1') : kind === ANSWER.bytes ? bytes : bytes.toString('utf16le');

// Reads packed numbers and bytes. Throws when they end too early.
export class Unpacker {
  #bytes;
  #at = 0;
  constructor(bytes) {
    this.#bytes = bytes;
  }
  get at() {
    return this.#at;
  }
  get length() {
    return this.#bytes.length;
  }
  goTo(at) {
    this.#at = at;
  }
  get done() {
    return this.#at >= this.#bytes.length;
  }
  take(n) {
    if (n > this.#bytes.length - this.#at) throw new Error('packed answers end too early');
    this.#at += n;
    return this.#bytes.subarray(this.#at - n, this.#at);
  }
  byte() {
    return this.take(1)[0];
  }
  varint() {
    // Not with byte(): a trace has millions of these, and most are one byte long.
    const first = this.#bytes[this.#at];
    if (first < 128) {
      this.#at++;
      return first;
    }
    let value = 0;
    for (let unit = 1; unit < 2 ** 63; unit *= 128) {
      const b = this.#bytes[this.#at++];
      if (b === undefined) throw new Error('packed answers end too early');
      value += (b & 127) * unit;
      if (b < 128) return value;
    }
    throw new Error('a packed number is too long');
  }
  text() {
    return this.take(this.varint());
  }
}

// Reads the answers of one realm, record after record. A run is a row of calls with the same answer:
// { api, first, count, place, real, kind, number | text }. `kind` is a number of ANSWER, never `integer` or `known`.
export class AnswerReader {
  #names = new Map();
  #texts = new Map();
  // A long text comes in a record of its own, before the first run that uses it.
  text(number, kind, bytes) {
    this.#texts.set(number, { kind, text: bytes });
  }
  read(bytes) {
    const runs = [];
    const at = new Unpacker(bytes);
    while (!at.done) {
      const head = at.varint();
      if (!head) {
        const number = at.varint();
        this.#names.set(number, at.text().toString('latin1'));
        continue;
      }
      const run = {
        api: this.#names.get(Math.floor(head / 4)),
        first: at.varint(),
        count: at.varint(),
        real: !!(head & 2),
      };
      if (head & 1) run.place = { script: at.varint(), line: at.varint(), column: at.varint() };
      Object.assign(run, this.#answer(at));
      // The record with its name was lost.
      if (run.api !== undefined) runs.push(run);
    }
    return runs;
  }
  #answer(at) {
    const kind = at.byte();
    if (!(kind in NAMES)) throw new Error(`unknown kind of answer ${kind}`);
    if (kind === ANSWER.number) return { kind, number: at.take(8).readDoubleLE() };
    if (kind === ANSWER.integer) {
      const n = at.varint();
      return { kind: ANSWER.number, number: n % 2 ? -(n + 1) / 2 : n / 2 };
    }
    if (kind === ANSWER.known) return this.#texts.get(at.varint()) ?? { kind: ANSWER.notKept };
    if (kind === ANSWER.digest) return { kind, of: at.byte(), size: at.varint(), digest: Buffer.from(at.take(8)) };
    if (!hasText(kind)) return { kind };
    const number = at.varint();
    const found = { kind, text: at.text() };
    if (number) this.#texts.set(number, found);
    return found;
  }
}

// Packs runs the same way, for a tape.
export class AnswerWriter {
  #out = [];
  #names = new Map();
  #texts = new Map();
  #varint(n) {
    for (; n >= 128; n = Math.floor(n / 128)) this.#out.push(Buffer.from([(n % 128) + 128]));
    this.#out.push(Buffer.from([n]));
  }
  #text(bytes) {
    this.#varint(bytes.length);
    this.#out.push(bytes);
  }
  add(run) {
    let api = this.#names.get(run.api);
    if (!api) {
      this.#names.set(run.api, (api = this.#names.size + 1));
      this.#varint(0);
      this.#varint(api);
      this.#text(Buffer.from(run.api, 'latin1'));
    }
    this.#varint(api * 4 + (run.real ? 2 : 0) + (run.place ? 1 : 0));
    this.#varint(run.first);
    this.#varint(run.count);
    if (run.place) for (const n of [run.place.script, run.place.line, run.place.column]) this.#varint(n);
    this.#answer(run);
  }
  #answer({ kind, number, text, of, size, digest }) {
    if (kind === ANSWER.number) {
      this.#number(number);
      return;
    }
    if (kind === ANSWER.digest) {
      this.#varint(kind);
      this.#varint(of);
      this.#varint(size);
      this.#out.push(digest);
      return;
    }
    if (!hasText(kind)) {
      this.#varint(kind);
      return;
    }
    const key = `${kind}:${text.toString('latin1')}`;
    const known = this.#texts.get(key);
    this.#varint(known ? ANSWER.known : kind);
    if (known) {
      this.#varint(known);
      return;
    }
    this.#texts.set(key, this.#texts.size + 1);
    this.#varint(this.#texts.size);
    this.#text(text);
  }
  #number(n) {
    if ((n | 0) === n && !Object.is(n, -0)) {
      this.#varint(ANSWER.integer);
      this.#varint(n < 0 ? -n * 2 - 1 : n * 2);
      return;
    }
    const bytes = Buffer.alloc(9);
    bytes[0] = ANSWER.number;
    bytes.writeDoubleLE(n, 1);
    this.#out.push(bytes);
  }
  bytes() {
    return Buffer.concat(this.#out);
  }
}
