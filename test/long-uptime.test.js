// The times of a recording count from the start of the computer. It can have been on for months.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Session } from '../src/session.js';
import { Recording } from './write-recording.js';

const DAY = 24 * 60 * 60 * 1000;
const DATE = 1_800_000_000_000;

function readAfter(days) {
  const r = new Recording();
  const at = days * DAY;
  r.add('PartBegin', { value: DATE, count: 1 }, { process: 0, stream: 0, at });
  r.add('StreamBegin', { type: 'page' });
  r.add('RealmBegin', { url: 'https://a.example/', frame: 'F', top: 'F' });
  const call = { api: 'Screen', value: 5, valueKind: 'number', count: 1, total: 1, stack: [] };
  r.add('ApiCall', { ...call, name: 'get width' });
  r.add('ApiCall', { ...call, name: 'get height' }, { at: at + 1000 });
  const session = new Session();
  session.feed(r.bytes);
  session.end();
  return session.items.map((i) => [i.name, Math.round(i.at - DATE)]);
}

test('a recording says the same when the computer has been on for a day, 105 days or ten years', () => {
  for (const days of [1, 105, 3650]) {
    assert.deepEqual(readAfter(days), [
      ['Screen.width', 3],
      ['Screen.height', 1000],
    ]);
  }
});
