// What the recorder writes while a page does nothing, see src/recorded-work.js.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { MAGIC, recordBytes } from '../src/record-writer.js';
import { RecordedWork } from '../src/recorded-work.js';
import { folderOf } from './vm-loop.js';

let sequence = 0;
const record = (kind, fields = {}) =>
  recordBytes({ kind, process: 7, stream: 1, realm: 1, time: 5, sequence: sequence++, fields });

test('idle turns and a few steps are no work, everything else is', (t) => {
  const file = path.join(folderOf(t), 'a.c1rec');
  fs.writeFileSync(file, MAGIC);
  const work = new RecordedWork(file);
  const says = (...records) => {
    fs.appendFileSync(file, Buffer.concat(records));
    return work.hasMore();
  };
  assert.equal(says(), false);
  assert.equal(says(record('StreamBegin')), true);
  assert.equal(says(), false, 'the same is not told twice');
  assert.equal(says(record('Turns'), record('Run'), record('Counts'), record('Answers')), false);
  assert.equal(says(record('Turns'), record('ApiCall'), record('Run')), true);
  assert.equal(says(record('Steps', { value: Buffer.alloc(300) })), false);
  assert.equal(says(record('Steps', { value: Buffer.alloc(200_000) })), true, 'code that calculates');
  const half = record('RequestStart');
  assert.equal(says(half.subarray(0, 20)), false, 'not whole yet');
  assert.equal(says(half.subarray(20)), true);
  const many = Array.from({ length: 5000 }, () => record('Turns'));
  assert.equal(says(...many, record('CookieWrite')), true);
  assert.equal(says(...many), false);
});
