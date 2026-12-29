// Recordings somebody kept: how the page lists them, reads them, and says which sites are in them.
import assert from 'node:assert/strict';
import test from 'node:test';
import { pageModule } from './page-files.js';
import { shop } from './shop.js';

const { beganAt, firstSites, fromKept, keptList } = await pageModule('recordings.js');
const { Reader } = await pageModule('reader.js');

const bytes = shop();
const NAME = '20261228-171302-406';
// What the browser has to answer. Pieces of 1000 bytes, to have more than one.
const browser = async (question) => {
  if (question === 'kept') return [{ name: NAME, parts: [{ number: 1, size: bytes.length }] }, { name: '../secrets' }];
  const [, name, number, offset] = /^kept\/([\d-]+)\/(\d+)\/(\d+)$/.exec(question);
  assert.deepEqual([name, number], [NAME, '1']);
  return Uint8Array.from(bytes.subarray(Number(offset), Number(offset) + 1000)).buffer;
};
const read = async (reader) => {
  const items = [];
  for (let more = true; more;) {
    const step = await reader.step();
    items.push(...step.items);
    more = step.more;
  }
  return items;
};

test('a kept recording is listed with its time and size, and read to its end', async () => {
  const [recording, ...others] = await keptList(browser);
  assert.equal(recording.at, Date.UTC(2026, 11, 28, 17, 13, 2, 406));
  assert.equal(recording.size, bytes.length);
  assert.deepEqual(others, [], 'only names the recorder gives');
  assert.equal(beganAt('today'), undefined);
  const reader = new Reader({ ask: fromKept(recording, browser) });
  await read(reader);
  assert.equal(reader.read, bytes.length);
  assert.ok(reader.session.items.length > 5);
});

test('a browser that does not know the question is no error', async () => {
  assert.equal(await keptList(() => Promise.reject(new Error('no answer'))), null);
});

test('the first sites come from the first piece', async () => {
  const whole = async (question) => {
    assert.equal(question, `kept/${NAME}/1/0`);
    return Uint8Array.from(bytes).buffer;
  };
  const sites = await firstSites({ name: NAME, parts: [{ number: 1 }] }, whole);
  assert.deepEqual(sites, ['shop.example']);
});
