import { Buffer, crc32 } from './platform.js';

// Reader for engine/record_format.h. It never guesses: whatever is missing or damaged is listed in `problems`.
// A file can be read while the browser is still writing it: give `feed` each new piece.
// `time` is in nanoseconds since the computer started. After 104 days a number is exact to two of them, not to one.
export const KINDS = {
  1: 'StreamBegin',
  2: 'StreamEnd',
  3: 'RealmBegin',
  4: 'RealmEnd',
  5: 'BlobPart',
  6: 'RingEnd',
  10: 'ClockRead',
  11: 'RandomRead',
  12: 'HostRead',
  13: 'TaskBegin',
  14: 'TaskEnd',
  15: 'MessageSend',
  16: 'MessageReceive',
  17: 'TaskSchedule',
  20: 'ScriptCompiled',
  21: 'CookieWrite',
  22: 'CookieRead',
  23: 'ScriptSeen',
  24: 'ApiCall',
  25: 'FunctionSeen',
  26: 'ApiAnswer',
  27: 'RequestStart',
  28: 'CookieOutcome',
  40: 'NetworkRequest',
  41: 'NetworkResponse',
  42: 'NetworkData',
  43: 'NetworkEnd',
  44: 'PartBegin',
  45: 'Cause',
  46: 'Run',
  47: 'SocketData',
  48: 'PeerData',
  49: 'WasmCall',
  50: 'Pause',
  30: 'PropertyLoad',
  31: 'PropertyStore',
  32: 'Call',
  33: 'Branch',
  34: 'Coverage',
  35: 'FunctionCode',
  36: 'Steps',
  60: 'Answers',
  61: 'AnswerText',
  62: 'Tape',
  63: 'Divergence',
  64: 'Turns',
  65: 'ProcessGone',
  66: 'AgentDid',
  67: 'PageClosed',
  68: 'Looked',
  69: 'Counts',
  70: 'Calls',
  71: 'Traced',
  72: 'Program',
  73: 'ContextNames',
  74: 'WasmSteps',
  75: 'Scripts',
  76: 'ScriptMatch',
  77: 'Build',
  78: 'Sockets',
  79: 'Console',
};
export const IDS = {
  1: 'Version',
  2: 'Type',
  3: 'ParentStream',
  4: 'ParentRealm',
  5: 'Url',
  6: 'Origin',
  7: 'Source',
  8: 'Value',
  9: 'Api',
  10: 'Name',
  11: 'Stack',
  12: 'Script',
  13: 'Task',
  14: 'Edge',
  15: 'Blob',
  16: 'Offset',
  17: 'Total',
  18: 'Count',
  19: 'Domain',
  20: 'Path',
  21: 'Expires',
  22: 'Result',
  23: 'Function',
  24: 'Site',
  25: 'Object',
  26: 'Key',
  27: 'ValueObject',
  28: 'End',
  29: 'Native',
  30: 'Ran',
  31: 'Frame',
  32: 'Argument',
  33: 'ValueKind',
  34: 'Line',
  35: 'Column',
  36: 'World',
  37: 'Reason',
  38: 'Request',
  39: 'Flags',
  40: 'Method',
  41: 'Headers',
  42: 'Encoding',
  43: 'Process',
  44: 'Top',
  45: 'Cause',
  46: 'Channel',
  47: 'Module',
  48: 'Memory',
  49: 'Locals',
  50: 'Call',
  51: 'Order',
  52: 'Before',
};
const MAGIC = Buffer.from([0x43, 0x31, 0x52, 0x45, 0x43, 0, 0, 1]);
const CLOCK_MOVES = 60_000; // The date of a computer can be set right while it records, in ms
const number = (v) => (v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v);
const lower = (s) => s[0].toLowerCase() + s.slice(1);
const decode = (type, b) => (type === 4 ? b.toString('latin1') : type === 5 ? b.toString('utf16le') : b);
const partsSaid = (n) => `${n} part${n > 1 ? 's' : ''} of the session ${n > 1 ? 'are' : 'is'}`;

export class RecordingReader {
  problems = [];
  #streams = new Map();
  #blobs = new Map();
  #lost = new Map();
  #rest = Buffer.alloc(0);
  #at = 0;
  #started = false;
  #broken = false;
  #sent = new Set();
  #received = [];
  #part;

  // Returns the records completed by these bytes.
  feed(bytes) {
    const file = this.#rest.length ? Buffer.concat([this.#rest, bytes]) : bytes,
      out = [];
    let at = 0;
    if (!this.#started) {
      if (file.length < 8 && MAGIC.subarray(0, file.length).equals(file)) {
        this.#rest = file;
        return out;
      }
      if (!file.subarray(0, 8).equals(MAGIC)) throw new Error('Not a C1 recording, or an unsupported version');
      this.#started = true;
      at = 8;
    }
    while (!this.#broken && file.length - at >= 16) {
      const size = file.readUInt32LE(at),
        end = at + 8 + size;
      if (size < 32) {
        this.problems.push(`bad record size at byte ${this.#at + at}`);
        this.#broken = true;
        break;
      }
      if (end > file.length) break;
      if (crc32(file.subarray(at + 8, end)) !== file.readUInt32LE(at + 4))
        this.problems.push(`damaged record at byte ${this.#at + at}`);
      else {
        const r = this.#take(this.#parse(file, at, end));
        if (r) out.push(r);
      }
      at = end;
    }
    this.#rest = Buffer.from(file.subarray(at));
    this.#at += at; // A copy, so the whole piece is not kept alive.
    return out;
  }
  #parse(file, at, end) {
    const kind = file.readUInt32LE(at + 12);
    const r = {
      process: file.readUInt32LE(at + 8),
      kind: KINDS[kind] ?? `kind ${kind}`,
      sequence: number(file.readBigUInt64LE(at + 16)),
      time: Number(file.readBigUInt64LE(at + 24)),
      stream: file.readUInt32LE(at + 32),
      realm: file.readUInt32LE(at + 36),
      fields: {},
    };
    for (let p = at + 40; p < end;) {
      const id = lower(IDS[file[p]] ?? `field${file[p]}`),
        type = file[p + 1];
      p += 2;
      let v;
      if (type === 1) {
        v = number(file.readBigUInt64LE(p));
        p += 8;
      } else if (type === 2) {
        v = file.readDoubleLE(p);
        p += 8;
      } else if (type === 6) {
        v = { blob: `${r.process}:${r.stream}:${file.readBigUInt64LE(p)}`, type: Number(file.readBigUInt64LE(p + 8)) };
        p += 16;
      } else if (type >= 3 && type <= 5) {
        const n = file.readUInt32LE(p);
        p += 4;
        v = decode(type, file.subarray(p, p + n));
        p += n;
      } else throw new Error(`Unknown field type ${type} at byte ${this.#at + p}`);
      if (id === 'argument')
        (r.fields.arguments ??= []).push({ value: v }); // In call order; the kind of one follows its value.
      else if (id === 'valueKind' && r.fields.arguments) r.fields.arguments.at(-1).kind = v;
      else r.fields[id] = v;
    }
    return r;
  }
  // Files that are read together count as one session, so it is said when they are not. The browser numbers the parts
  // of a session from 1; a recording in one file has 0, and older ones have no number. `value` is the date at `time`.
  #begin({ time, fields: { count, value } }) {
    const now = { count, time, clock: value - time / 1e6 };
    const last = this.#part;
    this.#part = now;
    if (!last) {
      if (count > 1)
        this.problems.push(`${partsSaid(count - 1)} missing before part ${count}, so the beginning is missing`);
      return;
    }
    const isLater =
      count === undefined || last.count === undefined ? time > last.time : count > Math.max(1, last.count);
    const isSameClock = Math.abs(now.clock - last.clock) < CLOCK_MOVES;
    if (isLater && isSameClock) {
      const missing = count - last.count - 1;
      if (missing > 0) this.problems.push(`${partsSaid(missing)} missing before part ${count}`);
      return;
    }
    const day = new Date(value);
    const from = Number.isNaN(day.getTime()) ? '' : ` from ${day.toISOString()}`;
    this.problems.push(
      `the part${from} is of another recording, or is there twice; it is shown as if it were one session`,
    );
  }
  #take(r) {
    const { fields: f, process } = r,
      key = `${process}:${r.stream}`;
    if (r.kind === 'RingEnd') {
      // Written by the browser process when the page process is gone.
      const seen = this.#lost.get(process) ?? 0;
      if (!f.result) this.problems.push(`process ${process} damaged its records; the rest was not read`);
      if (f.count > seen)
        this.problems.push(`process ${process} lost ${f.count - seen} records at the end of a stream`);
      for (const [k, s] of this.#streams) if (k.startsWith(`${process}:`)) s.ended = true;
      return r;
    }
    if (r.kind === 'PartBegin') this.#begin(r);
    // The browser process does not number its records: it writes them straight to the file.
    if (r.stream === 0) return r;
    let s = this.#streams.get(key);
    if (!s || (s.ended && r.sequence === 0)) this.#streams.set(key, (s = { next: 0, ended: false }));
    if (r.sequence !== s.next) {
      this.#lost.set(process, (this.#lost.get(process) ?? 0) + r.sequence - s.next);
      this.problems.push(`stream ${key} lost ${r.sequence - s.next} records before ${r.sequence}`);
    }
    s.next = r.sequence + 1;
    if (r.kind === 'StreamEnd') s.ended = true;
    if (r.kind === 'BlobPart') {
      // Always written before the record that uses them.
      const b = `${key}:${f.blob}`;
      let x = this.#blobs.get(b);
      if (!x) this.#blobs.set(b, (x = { total: f.total, size: 0, parts: [] }));
      if (f.offset === x.size) {
        x.parts.push(Buffer.from(f.value));
        x.size += f.value.length;
      }
      return;
    }
    const whole = (o, k) => {
      const v = o[k];
      if (!v?.blob) return;
      const x = this.#blobs.get(v.blob);
      this.#blobs.delete(v.blob);
      if (x && x.size === x.total) o[k] = decode(v.type, Buffer.concat(x.parts));
      else {
        o[k] = null;
        this.problems.push(`${r.kind} ${key}:${r.sequence} is missing part of its ${k}`);
      }
    };
    for (const k of Object.keys(f)) whole(f, k);
    for (const a of f.arguments ?? []) whole(a, 'value');
    if (r.kind === 'StreamBegin' && f.result === 0)
      this.problems.push(`stream ${key} can miss API and WASM calls made by optimised code`);
    if (f.stack) {
      const b = f.stack;
      f.stack = Array.from({ length: Math.floor(b.length / 12) }, (_, i) => ({
        script: b.readUInt32LE(i * 12),
        line: b.readUInt32LE(i * 12 + 4),
        column: b.readUInt32LE(i * 12 + 8),
      }));
    }
    if (r.kind === 'MessageSend') this.#sent.add(f.edge);
    if (r.kind === 'MessageReceive') this.#received.push(f.edge);
    return r;
  }
  // The recording goes on in another file. A part never ends inside a record.
  nextPart() {
    if (this.#rest.length && !this.#broken) this.problems.push('a part ends inside a record');
    this.#rest = Buffer.alloc(0);
    this.#started = this.#broken = false;
  }
  // Everything that is wrong with the recording if nothing more comes.
  finish() {
    const problems = [...this.problems];
    if (this.#rest.length && !this.#broken) problems.push('file ends inside a record');
    if (!this.#streams.size) problems.push('the recording is empty');
    for (const [key, s] of this.#streams) if (!s.ended) problems.push(`stream ${key} has no end`);
    for (const e of this.#received)
      if (!this.#sent.has(e)) problems.push(`message ${e} was received but its sending is not recorded`);
    return problems;
  }
}

export function readRecording(file) {
  if (file.length < 8) throw new Error('Not a C1 recording, or an unsupported version');
  const reader = new RecordingReader(),
    records = reader.feed(file),
    problems = reader.finish();
  return { records, problems, complete: problems.length === 0 };
}
