// Makes the file a replay reads, from a recording, and says afterwards how much of it the replay was given.
// recording -> readAnswers() -> makeTapes() -> browser with --c1-replay=FILE -> its own recording -> compareReplay()
import { ANSWER, AnswerReader, AnswerWriter, textOf } from './answers.js';
import { cutOf } from './cut-values.js';
import { packTurns } from './order.js';
import { Buffer, crc32 } from './platform.js';
import { readRecording, RecordingReader } from './recording.js';
import { packScripts } from './script-table.js';

// Numbers of engine/answer_tape.h.
const WHY = {
  1: 'the recording has no page or worker with this address, or not that many',
  2: 'the recorded page did not use this',
  3: 'the recorded page asked less often',
  4: 'the recording does not hold this answer',
  5: 'no recorded call from this line is left near here',
  6: 'the recorded calls came in another order; the recorded answer was given',
  7: 'the recorded answer does not fit here',
  8: 'this can only be compared, and it is not the same',
  9: 'the page has a slightly different address',
  10: 'the script has another text in this run, so its recorded answers were given one after the other',
};
const ORDER_GIVEN_UP = 11;
// The recorded answer was given, but the run was not the same.
const OUT_OF_ORDER = 6;
const OTHER_TEXT = 10;
const SIMILAR_PAGE = 9;

const calls = (runs) => runs.reduce((n, r) => n + r.count, 0);
const sum = (list, of) => list.reduce((n, x) => n + of(x), 0);

// Every realm of the page's own that was given answers, in the order they began:
// { worker, url, path, process, stream, realm, home, tape, exact, apis: Map(name -> runs) }. Feed it the records of a
// recording. `path` says which frame or worker it is among the others, `home` is what RealmPlaces knows it by.
export class AnswerBook {
  problems = [];
  #realms = new Map();
  #urls = new Map();
  #homes = new Map(); // Fields of the RealmBegin
  #paths = new Map();
  #workers = new Set();
  #worlds = new Set();
  #old = new Map();
  #keeps = false;

  add(r) {
    const thread = `${r.process}:${r.stream}`;
    const at = `${thread}:${r.realm}`;
    const f = r.fields;
    if (r.kind === 'StreamBegin' && f.type === 'worker') this.#workers.add(thread);
    else if (r.kind === 'Turns')
      this.#keeps = true; // Every browser that writes these also keeps answers.
    else if (r.kind === 'RealmBegin') {
      this.#urls.set(at, f.url ?? '');
      this.#paths.set(at, f.path ?? '');
      this.#homes.set(at, f);
      if (f.world !== undefined) this.#worlds.add(at);
    } else if (r.kind === 'AnswerText') this.#realm(r, at).reader.text(f.object, f.type, f.value ?? Buffer.alloc(0));
    else if (r.kind === 'Answers') this.#answers(r, at);
    else if (r.kind === 'ApiCall' && !this.#worlds.has(at)) this.#call(r, thread, at);
  }

  #realm(r, at) {
    let realm = this.#realms.get(at);
    if (!realm) {
      const { process, stream } = r;
      const worker = this.#workers.has(`${process}:${stream}`);
      realm = {
        worker,
        url: this.#urls.get(at) ?? '',
        path: this.#paths.get(at) ?? '',
        process,
        stream,
        realm: r.realm,
        home: this.#homes.get(at),
        apis: new Map(),
        reader: new AnswerReader(),
      };
      this.#realms.set(at, realm);
    }
    return realm;
  }
  #answers(r, at) {
    const realm = this.#realm(r, at);
    const f = r.fields;
    if (f.url !== undefined) Object.assign(realm, { url: f.url, tape: f.task });
    realm.exact = true;
    if (!f.value) return; // Part of it was lost; the reader of the recording says so.
    try {
      for (const run of realm.reader.read(f.value)) {
        const runs = realm.apis.get(run.api);
        if (runs) runs.push(run);
        else realm.apis.set(run.api, [run]);
      }
    } catch (e) {
      this.problems.push(`answers ${at}:${r.sequence} were not understood: ${e.message}`);
    }
  }

  // Recordings made before there were Answers only have some of the calls.
  #call(r, thread, at) {
    const f = r.fields;
    if (!f.api || f.api === f.name || f.name.startsWith('set ')) return;
    const api = `${f.api}.${f.name}`;
    const key = `${thread}:${api}`;
    const place = f.stack?.[0];
    const seen = this.#old.get(key) ?? [];
    seen.push({ at, r, total: f.total, place, ...answerOf(f) });
    this.#old.set(key, seen);
  }
  #fromCalls() {
    for (const [key, seen] of this.#old) {
      const api = key.split(':').slice(2).join(':');
      const same = seen.every((s) => sameAnswer(s, seen[0]));
      let last = 0;
      for (const { at, r, total, place, kind, number, text } of seen) {
        // An answer that never changed was also the answer of the calls that were only counted.
        const missed = Math.max(0, total - last - 1);
        last = total;
        const { apis } = this.#realm(r, at);
        const runs = apis.get(api) ?? [];
        apis.set(api, runs);
        const put = (run) => runs.push({ api, first: calls(runs), real: false, ...run });
        if (missed) put(same ? { kind, number, text, count: missed } : { kind: ANSWER.notKept, count: missed });
        put({ kind, number, text, count: 1, ...(place && { place }) });
      }
    }
    this.#old.clear();
  }

  // Nobody asked for anything. There is still something to replay: what ran, and in which order.
  #silent() {
    for (const at of this.#urls.keys()) {
      const [process, stream, realm] = at.split(':').map(Number);
      if (!this.#worlds.has(at)) this.#realm({ process, stream, realm }, at).exact = true;
    }
    return [...this.#realms.values()].filter((realm) => /^https?:/.test(realm.url));
  }

  realms() {
    const exact = [...this.#realms.values()].filter((realm) => realm.exact);
    // A browser that keeps answers keeps all of them. A realm without any then never asked for one.
    if (exact.length) return exact.filter((realm) => realm.apis.size);
    if (this.#keeps) return this.#silent();
    this.#fromCalls();
    return [...this.#realms.values()].filter((realm) => realm.apis.size);
  }
}

const sameAnswer = (a, b) =>
  a.kind === b.kind &&
  a.of === b.of &&
  Object.is(a.number, b.number) &&
  (a.text === b.text || (!!a.text && !!b.text && a.text.equals(b.text)));

// The answer in an ApiCall record. `of` is the class of an object, which a tape has no place for.
function answerOf({ value, valueKind: kind = '' }) {
  if (cutOf(kind)) return { kind: ANSWER.notKept };
  if (kind === 'boolean') return { kind: value ? ANSWER.true : ANSWER.false };
  if (kind === 'json') return { kind: ANSWER.json, text: Buffer.from(value, 'utf16le') };
  if (kind === 'undefined' || kind === 'null' || kind === 'threw') return { kind: ANSWER[kind] };
  if (typeof value === 'number') return { kind: ANSWER.number, number: value };
  if (typeof value === 'string') {
    const wide = [...value].some((c) => c.codePointAt(0) > 255);
    return { kind: wide ? ANSWER.utf16 : ANSWER.latin1, text: Buffer.from(value, wide ? 'utf16le' : 'latin1') };
  }
  if (value === null) return { kind: ANSWER.notKept };
  return value?.length ? { kind: ANSWER.bytes, text: value } : { kind: ANSWER.object, of: kind };
}

// `pieces` are the bytes of a recording, in order. `part: true` before a piece says that a new file begins.
export function readAnswers(pieces, seen = () => {}) {
  const book = new AnswerBook();
  const reader = new RecordingReader();
  for (const { bytes, part } of pieces) {
    if (part) reader.nextPart();
    for (const r of reader.feed(bytes)) {
      book.add(r);
      seen(r);
    }
  }
  const realms = book.realms();
  return { realms, problems: [...reader.finish(), ...book.problems] };
}

const field = (id, type, bytes) => {
  const head = Buffer.alloc(6);
  head[0] = id;
  head[1] = type;
  head.writeUInt32LE(bytes.length, 2);
  return Buffer.concat([head, bytes]);
};
const LATIN1 = 4;
const BYTES = 3;
const [TYPE, URL_FIELD, VALUE, PATH, ORDER] = [2, 5, 8, 20, 51];
const TAPE = 62;
const SCRIPTS = 75;
const SOCKETS = 78;
const MAGIC = Buffer.from([0x43, 0x31, 0x52, 0x45, 0x43, 0, 0, 1]);

// The tape file: a recording with nothing but Tape records. `change(run, realm)` may return another run, or
// several for its parts, to see what follows from it. `threads` are those of an OrderBook; the first realm of a thread
// carries the order for all of it. `tables` are those of a ScriptBook and of a SocketBook.
export function makeTapes(realms, change = (run) => run, threads = [], tables = []) {
  const out = [MAGIC];
  const put = (kind, { worker, url, path }, value, more = []) => {
    const fields = [
      field(TYPE, LATIN1, Buffer.from(worker ? 'worker' : 'page')),
      field(URL_FIELD, LATIN1, Buffer.from(url, 'latin1')),
      field(VALUE, BYTES, value),
      ...(path ? [field(PATH, LATIN1, Buffer.from(path, 'latin1'))] : []),
      ...more,
    ];
    const rest = Buffer.concat([Buffer.alloc(8 + 24), ...fields]);
    rest.writeUInt32LE(kind, 4); // The process before it and the envelope after it stay 0: no page wrote this.
    const head = Buffer.alloc(8);
    head.writeUInt32LE(rest.length, 0);
    head.writeUInt32LE(crc32(rest), 4);
    out.push(head, rest);
  };
  const orders = new Map(threads.map((t) => [t.thread, packTurns(t.turns)]));
  for (const realm of realms) {
    const packed = new AnswerWriter();
    for (const runs of realm.apis.values())
      for (const run of runs) for (const part of [change(run, realm)].flat()) packed.add({ ...part, real: false });
    const thread = `${realm.process}:${realm.stream}`;
    const order = realm.order ?? orders.get(thread);
    orders.delete(thread);
    put(TAPE, realm, packed.bytes(), order?.length ? [field(ORDER, BYTES, order)] : []);
  }
  for (const table of tables) {
    put(table.sockets ? SOCKETS : SCRIPTS, table, table.packed ?? packScripts(table.scripts));
  }
  return Buffer.concat(out);
}

// The realms a tape file was made from.
export function readTapes(bytes) {
  return readRecording(bytes)
    .records.filter((r) => r.kind === 'Tape')
    .map(({ fields: f }) => {
      const apis = new Map();
      for (const run of new AnswerReader().read(f.value)) {
        const runs = apis.get(run.api);
        if (runs) runs.push(run);
        else apis.set(run.api, [run]);
      }
      return { worker: f.type === 'worker', url: f.url ?? '', path: f.path ?? '', order: f.order, apis };
    });
}

// The tables of scripts and of WebSockets in a tape file, as makeTapes() takes them.
export function readTables(bytes) {
  return readRecording(bytes)
    .records.filter((r) => r.kind === 'Scripts' || r.kind === 'Sockets')
    .map(({ kind, fields: f }) => ({
      worker: f.type === 'worker',
      url: f.url ?? '',
      path: f.path ?? '',
      packed: f.value,
      sockets: kind === 'Sockets',
    }));
}

// The browser makes every blob address. A replay has it use the recorded one where it can; media sources and older
// recordings get a new one. Calling that a difference would hide the real ones, so it is counted apart.
const RENAMED = 'URL.createObjectURL';
const isRename = (d) => d.api === RENAMED || (d.type === SIMILAR_PAGE && d.url.startsWith('blob:'));

/** The answers that came too many or too large at once for the recorder: [{ api, count, of }], the most first. */
export function notKept(tapes) {
  const found = new Map();
  for (const [api, runs] of tapes.flatMap((t) => [...t.apis])) {
    const lost = calls(runs.filter((r) => r.kind === ANSWER.notKept || r.kind === ANSWER.digest));
    const old = found.get(api) ?? { api, count: 0, of: 0 };
    found.set(api, { api, count: old.count + lost, of: old.of + calls(runs) });
  }
  return [...found.values()].filter((x) => x.count).sort((a, b) => b.count - a.count);
}

// How a replay went. `recorded` are the realms its tape was made from, `replay` the pieces of the replay's recording.
// An older recording (`exact` is false) also has calls that no replay answers. What is left of those is not counted.
export function compareReplay(recorded, replay, { exact = true } = {}) {
  const scripts = new Map();
  const names = new Map();
  const divergences = [];
  const gaveUp = [];
  let problem = null;
  const where =
    (at) =>
    ({ script, line, column }) => {
      const fn = names.get(`${at}:${script}:${line}:${column}`) ?? '';
      return { url: scripts.get(`${at}:${script}`) ?? '', line, column, fn };
    };
  const { realms, problems } = readAnswers(replay, (r) => {
    const at = `${r.process}:${r.stream}`;
    const f = r.fields;
    if (r.kind === 'ScriptCompiled') scripts.set(`${at}:${f.script}`, f.url || f.name || '');
    else if (r.kind === 'ScriptSeen') scripts.set(`${at}:${f.script}`, f.url ?? '');
    else if (r.kind === 'FunctionSeen') names.set(`${at}:${f.script}:${f.line}:${f.column}`, f.name);
    else if (r.kind === 'Divergence') {
      if (f.reason) problem ??= f.reason;
      else if (f.type === ORDER_GIVEN_UP) gaveUp.push({ thread: at, waitedFor: f.name, instead: f.path });
      else divergences.push(divergence(r, where(at)));
    }
  });
  const pages = realms.map((realm) => pageReport(realm, recorded[realm.tape - 1]));
  const used = new Set(realms.map((r) => r.tape));
  const unused = recorded.filter((_, i) => !used.has(i + 1));
  const differences = divergences.filter((d) => !isRename(d)).sort((a, b) => a.time - b.time);
  const total = Object.fromEntries(['calls', 'handedBack', 'real', 'left'].map((k) => [k, sum(pages, (p) => p[k])]));
  total.left = exact ? total.left + sum(unused, (r) => sum([...r.apis.values()], calls)) : 0;
  const silent = !recorded.some((r) => r.apis.size);
  return {
    // An answer in another order is the recorded one, but the run was not the same.
    same:
      exact &&
      !problem &&
      (!!pages.length || silent) &&
      !total.real &&
      !total.left &&
      !differences.length &&
      !problems.length,
    ...total,
    notKept: sum(notKept(recorded), (x) => x.count),
    renamed: sum(realms, (r) => calls((r.apis.get(RENAMED) ?? []).filter((run) => run.real))),
    pages,
    unused: unused.map((r) => ({ url: r.url, worker: r.worker })),
    first: differences.find((d) => d.type !== SIMILAR_PAGE) ?? differences[0],
    divergences: differences,
    gaveUp,
    problems: [...(problem ? [`nothing was replayed: ${problem}`] : []), ...problems],
  };
}

function divergence({ fields: f, time, process, stream, realm }, where) {
  const stack = (f.stack ?? []).map(where);
  return {
    time,
    process,
    stream,
    realm,
    type: f.type,
    why: WHY[f.type] ?? `reason ${f.type}`,
    api: f.api ?? '',
    url: f.url ?? '',
    call: f.offset,
    count: f.count ?? 1,
    given: f.type === OUT_OF_ORDER || f.type === OTHER_TEXT ? 'recorded' : 'real',
    ...(f.line !== undefined && { expected: { line: f.line, column: f.column } }),
    ...(stack.length && { who: stack[0], stack }),
  };
}

function pageReport(realm, tape) {
  const own = [...realm.apis].filter(([api]) => api !== RENAMED);
  const all = own.flatMap(([, runs]) => runs);
  const real = calls(all.filter((r) => r.real));
  const apis = own.map(([api, runs]) => {
    const before = calls(tape?.apis.get(api) ?? []);
    const given = calls(runs.filter((r) => !r.real));
    return { api, recorded: before, calls: calls(runs), real: calls(runs) - given, left: Math.max(0, before - given) };
  });
  // What the recorded page asked for and the replayed one never did.
  const missing = [...(tape?.apis ?? [])]
    .filter(([api]) => api !== RENAMED && !realm.apis.has(api))
    .map(([api, runs]) => ({ api, recorded: calls(runs), calls: 0, real: 0, left: calls(runs) }));
  return {
    url: realm.url,
    worker: realm.worker,
    tape: realm.tape,
    ...(tape && tape.url !== realm.url && { recordedAs: tape.url }),
    calls: calls(all),
    handedBack: calls(all) - real,
    real,
    left: sum([...apis, ...missing], (a) => a.left),
    apis: [...apis, ...missing].filter((a) => a.real || a.left),
  };
}

// One answer as text, for people.
export const showAnswer = ({ kind, number, text }) => {
  if (kind === ANSWER.number) return String(number);
  const word = Object.entries(ANSWER).find(([, n]) => n === kind)[0];
  if (!text) return word;
  return kind === ANSWER.bytes ? text.toString('hex') : JSON.stringify(textOf(kind, text));
};
