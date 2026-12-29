// A payload that code fails on is made as short as it can be while it fails in the same way.
import assert from 'node:assert/strict';
import test from 'node:test';
import { shrinkText } from '../src/shrink-text.js';

test('letters go one by one, entries of JSON go first', async () => {
  const long = `${'abc'.repeat(3000)}-${'def'.repeat(3000)}`;
  assert.deepEqual((await shrinkText(long, (text) => text.includes('-'))).text, '-');
  const json = JSON.stringify({ a: 1, list: [1, { bad: 'x y', good: 2 }, 3], b: { c: 'long text' } });
  const still = (text) => {
    try {
      return JSON.parse(text).list.some((v) => v?.bad?.includes(' '));
    } catch {
      return false;
    }
  };
  const { text, tried, isSmallest } = await shrinkText(json, still);
  assert.deepEqual([JSON.parse(text), isSmallest], [{ list: [{ bad: ' ' }] }, true]);
  assert.ok(tried <= 50);
});

test('it stops after so many tries, and what it gives still fails', async () => {
  const text = [...Array(400).keys()].map((n) => (n % 7 ? 'a' : 'b')).join('');
  let asked = 0;
  const still = (some) => {
    asked++;
    return some.replaceAll('a', '').length >= 50;
  };
  const found = await shrinkText(text, still, { tries: 20 });
  assert.deepEqual([asked, found.tried, found.isSmallest], [20, 20, false]);
  assert.ok(still(found.text));
  await assert.rejects(
    shrinkText('abc', () => false),
    /nothing to shrink/,
  );
});
