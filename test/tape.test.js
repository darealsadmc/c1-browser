// The answers a replay is given: read from what the C++ side wrote, made into a tape, and compared with a replay.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import { ANSWER, AnswerReader, AnswerWriter } from '../src/answers.js';
import { readRecording } from '../src/recording.js';
import { leftNote, tell } from '../src/replay.js';
import { ScriptBook } from '../src/script-table.js';
import { AnswerBook, compareReplay, makeTapes, notKept, readAnswers, readTapes } from '../src/tape.js';

const data = path.join(import.meta.dirname, 'data');
const load = (name) => fs.readFileSync(path.join(data, name));
const answers = () => readAnswers([{ bytes: load('answers.c1rec') }]);

test('reads every answer the C++ side packed', () => {
  const { realms, problems } = answers();
  assert.deepEqual(problems, []);
  assert.deepEqual(
    realms.map((r) => r.url),
    ['https://t.example/?n=1', 'https://t.example/frame'],
  );
  const [page, frame] = realms;
  const place = { script: 7, line: 1, column: 5 };
  assert.deepEqual(
    page.apis.get('Performance.now').map((r) => [r.first, r.count, r.number]),
    [
      [0, 3, 0.5],
      [3, 3, 1.5],
      [6, 3, 2.5],
    ],
  );
  assert.deepEqual(page.apis.get('Performance.now')[0].place, place);
  const pictures = page.apis.get('HTMLCanvasElement.toDataURL');
  assert.deepEqual(
    pictures.map((r) => [r.first, r.text.length]),
    [
      [0, 5005],
      [1, 5005],
    ],
  );
  assert.deepEqual([...page.apis.get('Crypto.getRandomValues')[0].text], [0, 1, 255, 128]);
  assert.equal(page.apis.get('Document.get referrer')[0].text.toString('utf16le'), '\u4e2d');
  assert.equal(frame.apis.get('Performance.now')[0].number, -3);
  assert.equal(frame.apis.get('Navigator.get webdriver')[0].kind, ANSWER.false);
});

test('the tape the C++ test reads is what this code makes', (t) => {
  const book = new ScriptBook();
  const run = (kind, fields) => book.add({ process: 1, stream: 1, realm: 1, kind, fields });
  run('RealmBegin', { url: 'https://t.example/?n=1' });
  run('ScriptCompiled', { script: 3, url: 'https://t.example/a.js?v=1', source: 'eval("é中")' });
  run('ScriptCompiled', { script: 5, source: '\n\n é中\n', stack: [{ script: 3, line: 1, column: 1 }] });
  const made = makeTapes(answers().realms, undefined, [], book.tables());
  const file = path.join(data, 'tape.c1rec');
  if (process.env.C1_WRITE_DATA) fs.writeFileSync(file, made);
  assert.ok(made.equals(fs.readFileSync(file)), 'run this test with C1_WRITE_DATA=1 after changing the format');
  const { records } = readRecording(made);
  assert.deepEqual(
    records.map((r) => [r.kind, r.fields.type, r.fields.url]),
    [
      ['Tape', 'page', 'https://t.example/?n=1'],
      ['Tape', 'page', 'https://t.example/frame'],
      ['Scripts', 'page', 'https://t.example/?n=1'],
    ],
  );
  t.diagnostic(`${made.length} bytes`);
});

test('a tape read again is the same tape', () => {
  const made = makeTapes(answers().realms);
  assert.ok(makeTapes(readTapes(made)).equals(made));
});

test('packing and reading give the same runs back', () => {
  const text = (s) => ({ kind: ANSWER.latin1, text: Buffer.from(s) });
  const number = (n) => ({ kind: ANSWER.number, number: n });
  const all = [0, -0, 1, -1, 2147483647, -2147483648, 2147483648, 0.1, NaN, Infinity].map(number);
  const values = [...all, text('a'), text('a'), text(''), { kind: ANSWER.object }, { kind: ANSWER.null }];
  const runs = values.map((v, i) => ({ api: `A.${i % 3}`, first: i * 1000, count: 1 + i, real: i % 2 > 0, ...v }));
  runs[4].place = { script: 1, line: 70000, column: 2 ** 31 };
  const writer = new AnswerWriter();
  for (const r of runs) writer.add(r);
  assert.deepEqual(new AnswerReader().read(writer.bytes()), runs);
});

test('damaged answers are reported and do not take the others down', () => {
  const book = new AnswerBook();
  const { records } = readRecording(load('answers.c1rec'));
  for (const r of records) {
    const cut = r.kind === 'Answers' && r.realm === 1 && r.fields.url;
    book.add(cut ? { ...r, fields: { ...r.fields, value: r.fields.value.subarray(0, 20) } } : r);
  }
  const realms = book.realms();
  assert.ok(book.problems.length);
  assert.ok(realms.some((r) => r.url.endsWith('/frame')));
});

const record = (kind, realm, fields, more) => ({
  process: 1,
  stream: 1,
  sequence: 0,
  time: 5,
  kind,
  realm,
  fields,
  ...more,
});

test('objects of two classes are two answers, so what lies between them is not known', () => {
  const kindsOf = (...classes) => {
    const book = new AnswerBook();
    book.add(record('RealmBegin', 1, { url: 'https://t.example/' }));
    classes.forEach((valueKind, n) => {
      const call = { api: 'HTMLCanvasElement', name: 'getContext', total: 1 + 4 * n, count: 1, value: Buffer.alloc(0) };
      book.add(record('ApiCall', 1, { ...call, valueKind, stack: [{ script: 3, line: 1, column: 1 }] }));
    });
    return book
      .realms()[0]
      .apis.get('HTMLCanvasElement.getContext')
      .map((r) => r.kind);
  };
  const [one, two] = ['object WebGLRenderingContext', 'object WebGL2RenderingContext'];
  assert.deepEqual(kindsOf(one, one), [ANSWER.object, ANSWER.object, ANSWER.object]);
  assert.deepEqual(kindsOf(one, two), [ANSWER.object, ANSWER.notKept, ANSWER.object]);
});

test('a recording from before there were answers gives what it has', () => {
  const book = new AnswerBook();
  const call = (api, name, total, value, valueKind, line = 1) =>
    book.add(
      record('ApiCall', 1, { api, name, total, count: 1, value, valueKind, stack: [{ script: 3, line, column: 1 }] }),
    );
  book.add(record('StreamBegin', 0, { type: 'worker' }));
  book.add(record('RealmBegin', 1, { url: 'https://t.example/w.js' }));
  // Never changed, so the calls that were only counted had the same answer.
  call('Navigator', 'get platform', 1, 'Win32');
  call('Navigator', 'get platform', 8, 'Win32');
  // Changed: what lies between is not known.
  call('Performance', 'now', 1, 1.5);
  call('Performance', 'now', 4, 2.5, undefined, 9);
  call('Navigator', 'get onLine', 1, 1, 'boolean');
  call('HTMLCanvasElement', 'toDataURL', 1, 'data:', 'first part of 90000 characters');
  call('', 'AudioContext', 1, null, 'object AudioContext');
  const [realm] = book.realms();
  assert.equal(realm.worker, true);
  assert.ok(!realm.exact);
  const runs = (api) => realm.apis.get(api).map((r) => [r.first, r.count, r.kind, r.number ?? r.text?.toString()]);
  assert.deepEqual(runs('Navigator.get platform'), [
    [0, 1, 6, 'Win32'],
    [1, 6, 6, 'Win32'],
    [7, 1, 6, 'Win32'],
  ]);
  assert.deepEqual(runs('Performance.now'), [
    [0, 1, 4, 1.5],
    [1, 2, ANSWER.notKept, undefined],
    [3, 1, 4, 2.5],
  ]);
  assert.deepEqual(runs('Navigator.get onLine'), [[0, 1, ANSWER.true, undefined]]);
  assert.deepEqual(runs('HTMLCanvasElement.toDataURL'), [[0, 1, ANSWER.notKept, undefined]]);
  assert.equal(realm.apis.size, 4);
});

const u64 = (id, n) => {
  const b = Buffer.alloc(10);
  b[0] = id;
  b[1] = 1;
  b.writeBigUInt64LE(BigInt(n), 2);
  return b;
};
const bytes = (id, type, b) => {
  const head = Buffer.alloc(6);
  head[0] = id;
  head[1] = type;
  head.writeUInt32LE(b.length, 2);
  return Buffer.concat([head, b]);
};
const framed = (b) => {
  const head = Buffer.alloc(8);
  head.writeUInt32LE(b.length);
  head.writeUInt32LE(zlib.crc32(b), 4);
  return Buffer.concat([head, b]);
};

// A replay as its recorder would write it, made from the same pieces.
function replayFile(realms, extra = []) {
  const out = [Buffer.from([0x43, 0x31, 0x52, 0x45, 0x43, 0, 0, 1])];
  let sequence = 0;
  const put = (kind, realm, fields) => {
    const head = Buffer.alloc(32);
    head.writeUInt32LE(9, 0);
    head.writeUInt32LE(kind, 4);
    head.writeBigUInt64LE(BigInt(sequence), 8);
    head.writeBigUInt64LE(BigInt(1000 + sequence++), 16);
    head.writeUInt32LE(1, 24);
    head.writeUInt32LE(realm, 28);
    out.push(framed(Buffer.concat([head, ...fields])));
  };
  put(1, 0, [bytes(2, 4, Buffer.from('page'))]);
  realms.forEach(({ url, tape, runs }, i) => {
    const w = new AnswerWriter();
    for (const r of runs) w.add(r);
    put(60, i + 1, [bytes(5, 4, Buffer.from(url)), u64(13, tape), bytes(8, 3, w.bytes())]);
  });
  for (const [kind, realm, fields] of extra) put(kind, realm, fields);
  put(2, 0, []);
  return Buffer.concat(out);
}
const flat = (realm) => [...realm.apis.values()].flat();

test('a replay that was given everything counts as the same', () => {
  const { realms } = answers();
  const file = replayFile(realms.map((r, i) => ({ url: r.url, tape: i + 1, runs: flat(r) })));
  const report = compareReplay(realms, [{ bytes: file }]);
  assert.deepEqual(report.problems, []);
  assert.deepEqual([report.same, report.calls, report.handedBack, report.real, report.left], [true, 15, 15, 0, 0]);
});

test('what differs is counted, and the first difference is named', () => {
  const { realms } = answers();
  const runs = flat(realms[0]).filter((r) => r.api !== 'Document.get referrer');
  runs.push({ api: 'Performance.now', first: 9, count: 4, real: true, kind: ANSWER.number, number: 99 });
  const stack = Buffer.alloc(12);
  [7, 30, 2].forEach((n, i) => stack.writeUInt32LE(n, i * 4));
  const extra = [
    [23, 1, [u64(12, 7), bytes(5, 4, Buffer.from('https://t.example/a.js'))]],
    [63, 1, [u64(2, 3), bytes(9, 4, Buffer.from('Performance.now')), u64(16, 9), bytes(11, 3, stack)]],
  ];
  const report = compareReplay(realms, [
    { bytes: replayFile([{ url: 'https://t.example/?n=2', tape: 1, runs }], extra) },
  ]);
  assert.equal(report.same, false);
  // Nobody asked for the referrer, and the frame never came.
  assert.deepEqual([report.calls, report.handedBack, report.real, report.left], [16, 12, 4, 3]);
  // Everything that is read out of such a replay says so.
  assert.match(
    leftNote({ able: true, exact: true, ...report }),
    /12 of 16 answers .* 4 from this browser; 3 recorded ones/,
  );
  assert.equal(leftNote({ able: true, exact: true, ...report, same: true }), null);
  assert.deepEqual(report.unused, [{ url: 'https://t.example/frame', worker: false }]);
  assert.equal(report.pages[0].recordedAs, 'https://t.example/?n=1');
  assert.deepEqual(
    report.pages[0].apis.map((a) => [a.api, a.real, a.left]),
    [
      ['Performance.now', 4, 0],
      ['Document.get referrer', 0, 1],
    ],
  );
  assert.equal(report.first.api, 'Performance.now');
  assert.equal(report.first.call, 9);
  assert.match(report.first.why, /asked less often/);
  assert.deepEqual(report.first.who, { url: 'https://t.example/a.js', line: 30, column: 2, fn: '' });
});

test('a replay that gave up the recorded order says so, although every answer was given again', () => {
  const { realms } = answers();
  const runs = realms.map((r, i) => ({ url: r.url, tape: i + 1, runs: flat(r) }));
  const text = (id, value) => bytes(id, 4, Buffer.from(value));
  const given = [63, 1, [u64(2, 11), text(10, 'script /never.js'), text(20, 'task set 1:4')]];
  const report = compareReplay(realms, [{ bytes: replayFile(runs, [given]) }]);
  assert.equal(report.same, true);
  assert.deepEqual(report.gaveUp, [{ thread: '9:1', waitedFor: 'script /never.js', instead: 'task set 1:4' }]);
  assert.match(leftNote({ able: true, exact: true, ...report }), /in another order/);
  const told = tell({ able: true, exact: true, order: [], ...report }).join(' ');
  assert.match(told, /given up in one thread.*"script \/never.js", and "task set 1:4" went first/);
});

test('a new blob address is no difference, but it is counted', () => {
  const blob = (n) => [
    {
      api: 'URL.createObjectURL',
      first: 0,
      count: 1,
      kind: ANSWER.latin1,
      text: Buffer.from(`blob:https://t.example/${n}`),
    },
  ];
  const recorded = [{ worker: false, url: 'https://t.example/', apis: new Map([['URL.createObjectURL', blob(1)]]) }];
  const run = { ...blob(2)[0], real: true };
  const differs = [63, 1, [u64(2, 8), bytes(9, 4, Buffer.from('URL.createObjectURL')), u64(16, 0)]];
  const file = replayFile([{ url: 'https://t.example/', tape: 1, runs: [run] }], [differs]);
  const report = compareReplay(recorded, [{ bytes: file }]);
  assert.deepEqual([report.same, report.renamed, report.calls, report.first], [true, 1, 0, undefined]);
});

test('one answer can be changed to see what follows from it', () => {
  const { realms } = answers();
  const change = (run) => (run.api === 'Navigator.get webdriver' ? { ...run, kind: ANSWER.true } : run);
  const { records } = readRecording(makeTapes(realms, change));
  const runs = new AnswerReader().read(records[1].fields.value);
  assert.equal(runs.find((r) => r.api === 'Navigator.get webdriver').kind, ANSWER.true);
});

test('a replay whose code started in another order says so, also when every answer was given again', () => {
  const report = (thread) => ({
    able: true,
    exact: true,
    same: true,
    problems: [],
    order: [{ turns: 8, same: 1, ...thread }],
  });
  // Three scripts put in by code, whose answers came in another order than they were asked for.
  const swapped = report({ expected: 'script /s1.js', got: 'script /s0.js' });
  assert.match(leftNote(swapped), /every recorded answer .* in another order/);
  // One of the two only ended earlier.
  for (const thread of [{ expected: 'event load' }, { got: 'event load' }, {}])
    assert.equal(leftNote(report(thread)), null);
  // Reports from before the order was compared.
  assert.equal(leftNote({ ...swapped, order: undefined }), null);
});

test('answers the recorder did not keep are counted for each API, and a replay without them says so', () => {
  const api = 'AudioBuffer.getChannelData';
  const runs = [
    { api, first: 0, count: 2, kind: ANSWER.bytes, text: Buffer.from('12345678') },
    { api, first: 2, count: 5, kind: ANSWER.notKept },
    { api: 'Date.now', first: 0, count: 1, kind: ANSWER.number, number: 5 },
  ];
  const tape = { url: 'https://t.example/', worker: false, apis: Map.groupBy(runs, (r) => r.api) };
  const recorded = readTapes(makeTapes([tape]));
  assert.deepEqual(notKept(recorded), [{ api, count: 5, of: 7 }]);
  const given = runs.map((r) => (r.kind === ANSWER.notKept ? { ...runs[0], first: 2, count: 5, real: true } : r));
  const report = compareReplay(recorded, [{ bytes: replayFile([{ url: tape.url, tape: 1, runs: given }]) }]);
  assert.deepEqual([report.same, report.real, report.notKept], [false, 5, 5]);
  assert.match(leftNote({ able: true, exact: true, ...report }), /5 from this browser; the recorder did not keep 5/);
});

test('of an answer that was not kept the digest is read, put into the tape and still counted', () => {
  const api = 'AudioBuffer.getChannelData';
  const digest = Buffer.from('0102030405060708', 'hex');
  const runs = [{ api, first: 0, count: 3, kind: ANSWER.digest, of: ANSWER.bytes, size: 4000000, digest }];
  const tape = { url: 'https://t.example/', worker: false, apis: new Map([[api, runs]]) };
  const recorded = readTapes(makeTapes([tape]));
  const [run] = recorded[0].apis.get(api);
  assert.deepEqual([run.kind, run.of, run.size, run.digest], [ANSWER.digest, ANSWER.bytes, 4000000, digest]);
  assert.deepEqual(notKept(recorded), [{ api, count: 3, of: 3 }]);
  // The browser made the same one in the replay.
  const again = compareReplay(recorded, [{ bytes: replayFile([{ url: tape.url, tape: 1, runs }]) }]);
  assert.deepEqual([again.same, again.real, again.notKept], [true, 0, 3]);
});

// #506: a page with a worker that asks in an endless loop. Each byte had a Buffer of its own.
test('a million answers are packed in little memory and read back as they were', () => {
  const kinds = [
    (n) => ({ kind: ANSWER.number, number: n / 7 }),
    (n) => ({ kind: ANSWER.number, number: n % 2 ? -n : n * 2 ** 21 }),
    (n) => ({ kind: ANSWER.latin1, text: Buffer.from(`t${n % 300}`) }),
    () => ({ kind: ANSWER.true }),
  ];
  const run = (n) => ({ api: `a${n % 3}`, first: n, count: 1 + (n % 200), real: n % 5 === 0, ...kinds[n % 4](n) });
  const packed = new AnswerWriter();
  const before = process.memoryUsage();
  for (let n = 0; n < 1e6; n++) packed.add(run(n));
  const { heapUsed, external } = process.memoryUsage();
  assert.ok(heapUsed + external - before.heapUsed - before.external < 150e6, `${heapUsed + external}`);
  const back = new AnswerReader().read(packed.bytes());
  assert.equal(back.length, 1e6);
  for (let n = 0; n < 1e6; n += 997) assert.deepEqual({ ...back[n] }, run(n));
});
