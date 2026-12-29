// Files that are opened together count as one session, so it has to be said when they are not.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Session } from '../src/session.js';
import { shop } from './shop.js';
import { inParts, Recording } from './write-recording.js';

// As interface/reader.js reads them
function opened(files) {
  const session = new Session();
  files.forEach((bytes, n) => {
    if (n) session.nextPart();
    session.feed(new Uint8Array(bytes));
  });
  session.end();
  return { items: session.items.length, problems: session.problems.length, said: session.problems };
}

test('the parts of one session give what the whole gives', () => {
  assert.deepEqual(opened(inParts(shop(), 4)), opened([shop()]));
});

const says = (files, words) =>
  assert.deepEqual(opened(files).said.filter((x) => words.test(x)).length, 1, JSON.stringify(opened(files).said));
const ANOTHER = /another recording, or is there twice/;

test('two recordings, or one twice, are not one visit without a word', () => {
  for (const other of [shop(), shop({ words: 'other' })]) says([shop(), other], ANOTHER);
});

// As the browser writes them: every part says its number and the date at a moment of the recorder's clock.
function part(count, { at, date = 1_800_000_000_000 + at } = {}) {
  const r = new Recording();
  r.add('PartBegin', { value: date, count }, { process: 0, stream: 0, at });
  return r.bytes;
}
const S = 1000;

test('parts in their order are one session, also when the clock was set right by a second', () => {
  const parts = [part(4, { at: 5 * S }), part(5, { at: 9 * S }), part(6, { at: 12 * S, date: 1_800_000_013_000 })];
  assert.deepEqual(
    opened(parts).said.filter((x) => x.includes('part')),
    ['3 parts of the session are missing before part 4, so the beginning is missing'],
  );
});

test('a part that is missing, given twice, of another session or of another computer is told', () => {
  says([part(1, { at: S }), part(4, { at: 9 * S })], /^2 parts of the session are missing before part 4$/);
  says([part(1, { at: S }), part(1, { at: S })], ANOTHER);
  says([part(0, { at: S }), part(0, { at: 9 * S })], ANOTHER);
  says([part(1, { at: S }), part(2, { at: 2 * S }), part(1, { at: 9 * S })], ANOTHER);
  says([part(1, { at: S }), part(2, { at: 2 * S, date: 1_700_000_000_000 })], ANOTHER);
});
