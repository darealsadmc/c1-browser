// A request of two lines of JSON, a long one and one with a value that looks packed. Four times the length may take
// about four times as long, not sixteen times.
import assert from 'node:assert/strict';
import test from 'node:test';
import { stateOf } from '../src/unwrap.js';

const PACKED = 'q3Vx0Lk9ZpT7mBw2RsYd8HfJ4NcEa1Gu';
const body = (n) =>
  `${JSON.stringify(Array.from({ length: n }, (_, i) => ({ a: 'word', b: i })))}\n${JSON.stringify({ p: PACKED })}`;
function timeOf(n) {
  const begun = performance.now();
  stateOf(body(n));
  return performance.now() - begun;
}

test('two lines of JSON are read in a time that grows with their length', () => {
  timeOf(100);
  const [short, long] = [timeOf(500), timeOf(2000)];
  assert.ok(long < 8 * short, `${Math.round(short)} ms and ${Math.round(long)} ms for four times the length`);
});
