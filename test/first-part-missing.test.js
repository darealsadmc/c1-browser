// The browser cuts a long session into parts and removes the oldest ones to save room. A file says which part it is, so
// whoever opens only the later ones can be told that the beginning is missing.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Session } from '../src/session.js';
import { Recording } from './write-recording.js';

function saidOf(numbers) {
  const session = new Session();
  for (const [n, count] of numbers.entries()) {
    const part = new Recording();
    const at = 1000 * count;
    part.add('PartBegin', { value: 1_800_000_000_000 + at, count }, { process: 0, stream: 0, at });
    if (n) session.nextPart();
    session.feed(new Uint8Array(part.bytes));
  }
  session.end();
  return session.problems.join('\n');
}

test('a session from its first part on has no gap', () => assert.doesNotMatch(saidOf([1, 2]), /missing/));
test('a part that is missing in the middle is told', () => assert.match(saidOf([1, 3]), /missing before part 3/));
test('parts that are missing at the beginning are told', () => {
  assert.match(saidOf([4, 5]), /missing/);
});
