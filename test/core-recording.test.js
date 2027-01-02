// The reader of recordings in the core gives the same records and the same problems as src/recording.js, for what the
// engine wrote, for damaged files and for records that were made up.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { crc32 } from 'node:zlib';
import { randomFrom } from '../bench/blind/random.js';
import { Batches } from '../src/batches.js';
import { MAGIC } from '../src/record-writer.js';
import { IDS, KINDS, RecordingReader } from '../src/recording.js';
import { saysOf, skip } from './built-core.js';
import { inParts } from './write-recording.js';

const DATA = path.join(import.meta.dirname, 'data');
const FILES = fs.readdirSync(DATA).filter((name) => name.endsWith('.c1rec'));
const load = (name) => fs.readFileSync(path.join(DATA, name));
const SEED = 11;

const plain = (v) => {
  if (v === null) return 'null';
  if (Buffer.isBuffer(v)) return `{"bytes":"${v.toString('hex')}"}`;
  if (typeof v === 'string') return JSON.stringify(v);
  const isOdd = typeof v === 'number' && (!Number.isFinite(v) || Object.is(v, -0));
  return isOdd ? `{"double":"${Object.is(v, -0) ? '-0' : v}"}` : String(v);
};
function written({ kind, process, stream, realm, sequence, time, fields }) {
  const inside = ([name, v]) => {
    if (name === 'arguments')
      return `[${v.map((a) => `[${[a.value, ...('kind' in a ? [a.kind] : [])].map(plain)}]`).join()}]`;
    return name === 'stack' && v && !Buffer.isBuffer(v)
      ? `[${v.map((at) => `[${at.script},${at.line},${at.column}]`).join()}]`
      : plain(v);
  };
  const all = Object.entries(fields).sort(([a], [b]) => (a < b ? -1 : 1));
  const inFields = all.map((one) => `"${one[0]}":${inside(one)}`).join();
  return `["${kind}",${process},${stream},${realm},${sequence},${time},{${inFields}}]`;
}
function readByJavaScript(files, piece) {
  const reader = new RecordingReader();
  const batches = new Batches();
  const [records, pieces] = [[], []];
  try {
    for (const [n, bytes] of files.entries()) {
      if (n) reader.nextPart();
      for (let at = 0; at < bytes.length; at += piece) {
        const some = bytes.subarray(at, at + piece);
        pieces.push(...[...batches.add(some)].map((one) => one.length));
        records.push(...reader.feed(some).map(written));
      }
      pieces.push(batches.end().length);
    }
  } catch (e) {
    return `{"error":${JSON.stringify(e.message)}}`;
  }
  const problems = reader.finish().map((one) => JSON.stringify(one));
  return `{"records":[${records}],"problems":[${problems}],"pieces":[${pieces}]}`;
}
/** Each case is { name, files, piece }. Gives how many of the answers held records, and how many problems. */
function compare(cases) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-records-'));
  try {
    const asked = cases.map(({ files, piece }, n) => ({
      piece,
      files: files.map((bytes, part) => {
        const file = path.join(folder, `${n}-${part}`);
        fs.writeFileSync(file, bytes);
        return file;
      }),
    }));
    const found = saysOf('records', asked);
    assert.equal(found.length, cases.length);
    const sums = { records: 0, problems: 0, errors: 0 };
    for (const [n, { name, files, piece }] of cases.entries()) {
      const expected = readByJavaScript(files, piece);
      if (found[n] !== expected) {
        const at = [...expected].findIndex((c, i) => c !== found[n][i]);
        const near = (text) => text.slice(Math.max(0, at - 200), at + 200);
        assert.fail(`${name}, by ${piece} bytes\nJavaScript: ${near(expected)}\nRust:       ${near(found[n])}`);
      }
      const { records = [], problems = [], error } = JSON.parse(expected);
      sums.records += records.length;
      sums.problems += problems.length;
      sums.errors += error ? 1 : 0;
    }
    return sums;
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}
const WHOLE = 1 << 30;

test('what the engine wrote is read the same, whole, in pieces and in parts', { skip }, () => {
  const cases = FILES.flatMap((name) => {
    const bytes = load(name);
    const pieces = [13, 1000, WHOLE].map((piece) => ({ name, files: [bytes], piece }));
    const parts = [2, 5].map((count) => ({ name: `${name} in parts`, files: inParts(bytes, count), piece: WHOLE }));
    return [...pieces, ...parts];
  });
  const { records } = compare(cases);
  assert.ok(records > 800, String(records));
});

const placesOf = (bytes) => {
  const places = [];
  for (let at = MAGIC.length; at + 8 < bytes.length; at += 8 + bytes.readUInt32LE(at)) places.push(at);
  return places;
};
// Each gives the parts of a file to which something happened.
const DAMAGE = {
  'cut off': (bytes, next) => [bytes.subarray(0, next(bytes.length))],
  'a bit is turned': (bytes, next) => {
    const out = Buffer.from(bytes);
    for (let left = 1 + next(3); left; left--) out[next(out.length)] ^= 1 << next(8);
    return [out];
  },
  'a wrong size': (bytes, next) => {
    const out = Buffer.from(bytes);
    const places = placesOf(out);
    out.writeUInt32LE([0, 7, 31, 32, 33, 0xffffffff, next(5000)][next(7)], places[next(places.length)]);
    return [out];
  },
  'records are missing': (bytes, next) => {
    const places = [...placesOf(bytes), bytes.length];
    const from = next(places.length - 1);
    const to = Math.min(places.length - 1, from + 1 + next(4));
    return [Buffer.concat([bytes.subarray(0, places[from]), bytes.subarray(places[to])])];
  },
  'records are there twice': (bytes, next) => {
    const places = [...placesOf(bytes), bytes.length];
    const at = next(places.length - 1);
    return [Buffer.concat([bytes.subarray(0, places[at + 1]), bytes.subarray(places[at])])];
  },
  'a part is missing, cut off or there twice': (bytes, next) => {
    const parts = inParts(bytes, 2 + next(4));
    const n = next(parts.length);
    if (!next(3)) parts.splice(n, 1);
    else if (next(2)) parts[n] = parts[n].subarray(0, next(parts[n].length));
    else parts.push(parts[n]);
    return parts.length ? parts : [bytes];
  },
};
for (const [what, damaged] of Object.entries(DAMAGE)) {
  test(`damage is told the same: ${what}`, { skip }, () => {
    const next = randomFrom(SEED).below;
    const cases = FILES.flatMap((name) => {
      const bytes = load(name);
      return Array.from({ length: bytes.length > 100_000 ? 20 : 120 }, (_, n) => ({
        name: `${name}, number ${n}`,
        files: damaged(bytes, next),
        piece: next(3) ? WHOLE : 1 + next(300),
      }));
    });
    assert.ok(compare(cases).problems > 100);
  });
}

// The reader itself counts with these, and the engine never writes them as anything else.
const WHOLE_ONLY = new Set(['Edge', 'Count', 'Blob', 'Total', 'Offset']);
// Records with any fields of any type, with long values in parts of which some are missing
function madeUp(next) {
  const word = (n) => {
    const out = Buffer.alloc(4);
    out.writeUInt32LE(n);
    return out;
  };
  const long = (n) => {
    const out = Buffer.alloc(8);
    out.writeBigUInt64LE(BigInt.asUintN(64, BigInt(n)));
    return out;
  };
  const double = (n) => {
    const out = Buffer.alloc(8);
    out.writeDoubleLE(n);
    return out;
  };
  const of = (list) => list[next(list.length)];
  const numbers = [0, 1, 2, 3, 255, 65536, 2 ** 53 - 1, 2n ** 53n, 2n ** 64n - 1n, 1_798_484_265_288];
  const doubles = [0, -0, 0.1, 1e21, 1e-7, NaN, Infinity, 1_798_484_265_288.25, 5e-324];
  const bytes = (length) => Buffer.from(Array.from({ length }, () => (next(4) ? 32 + next(90) : next(256))));
  const ids = Object.keys(IDS).map(Number);
  const kinds = Object.keys(KINDS).map(Number).filter((kind) => kind !== 5); // prettier-ignore
  const out = [MAGIC];
  const sequences = new Map();
  let blobs = 0;
  let time = 0;
  const record = (kind, process, stream, fields) => {
    const key = `${process}:${stream}`;
    const sequence = (sequences.get(key) ?? 0) + (next(25) ? 0 : next(5) - 1);
    sequences.set(key, Math.max(0, sequence) + 1);
    time += next(1e9);
    const head = [word(process), word(kind), long(Math.max(0, sequence)), long(time), word(stream), word(next(3))];
    const body = Buffer.concat([...head, ...fields]);
    out.push(word(body.length), word(crc32(body)), body);
  };
  const sized = (type, v) => [Buffer.from([type]), word(v.length), v];
  for (let left = 20 + next(60); left; left--) {
    const [process, stream] = [1 + next(3), next(8) ? 1 + next(2) : 0];
    const kind = next(30) ? of(kinds) : 9000 + next(9);
    const fields = [];
    for (let count = next(7); count; count--) {
      const id = next(4) ? of(ids) : of([32, 32, 33, 11, 14, 18, 22]);
      const type = WHOLE_ONLY.has(IDS[id]) ? 1 : id === 11 ? 3 : 1 + next(6);
      fields.push(Buffer.from([id]));
      const isExact = WHOLE_ONLY.has(IDS[id]) || KINDS[kind] === 'PartBegin';
      if (type === 1) fields.push(Buffer.from([1]), long(of(isExact ? numbers.slice(0, 7) : numbers)));
      else if (type === 2) fields.push(Buffer.from([2]), double(of(doubles)));
      else if (type < 6) fields.push(...sized(type, bytes(2 * next(20))));
      else if (stream && id !== 33 && KINDS[kind] !== 'RingEnd') {
        const whole = bytes(2 * next(40));
        const blob = ++blobs;
        for (let at = 0; at < whole.length; at += 24) {
          const number = (id, n) => [Buffer.from([id, 1]), long(n)];
          const part = [...number(15, blob), ...number(17, whole.length), ...number(16, at)];
          part.push(Buffer.from([8]), ...sized(3, whole.subarray(at, at + 24)));
          if (next(12)) record(5, process, stream, part);
        }
        fields.push(Buffer.from([6]), long(blob), long(3 + next(3)));
      } else fields.push(Buffer.from([1]), long(7));
    }
    record(kind, process, stream, fields);
  }
  return Buffer.concat(out);
}
test('records that were made up are read the same', { skip }, () => {
  const next = randomFrom(SEED).below;
  const cases = Array.from({ length: 500 }, (_, n) => {
    const bytes = madeUp(next);
    const files = next(3) ? [bytes] : inParts(bytes, 3);
    return { name: `made-up ${n}`, files, piece: next(2) ? WHOLE : 1 + next(500) };
  });
  const { records, problems, errors } = compare(cases);
  assert.ok(records > 15_000 && problems > 2000 && !errors, JSON.stringify({ records, problems, errors }));
});

test('what is no recording, and a type of field that nobody knows, is refused with the same words', { skip }, () => {
  const other = Buffer.concat([MAGIC.subarray(0, 7), Buffer.from([2]), load('full.c1rec').subarray(8)]);
  const unknown = Buffer.from(load('full.c1rec'));
  const at = placesOf(unknown)[1];
  unknown[at + 8 + 33] = 9;
  const size = unknown.readUInt32LE(at);
  unknown.writeUInt32LE(crc32(unknown.subarray(at + 8, at + 8 + size)), at + 4);
  const files = [Buffer.from('not a recording'), other, unknown];
  const cases = files.map((bytes, n) => ({ name: `refused ${n}`, files: [bytes], piece: WHOLE }));
  assert.equal(compare(cases).errors, 3);
});
