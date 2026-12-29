// What an error says when a script did not run in the replay that should have traced it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { unreached } from '../src/trace-run.js';

const replay = { able: true, exact: true, same: false, handedBack: 12, calls: 16, real: 4, left: 3 };

test('it says that time ran out, and how far the replay was the recorded one', () => {
  assert.equal(unreached({ replay: { ...replay, same: true } }), 'The replay did not reach this script');
  assert.equal(
    unreached({ late: 120, replay }),
    'The replay did not reach this script: it was ended after 120 seconds, while the page was still at work; the ' +
      'replay left the recorded way: 12 of 16 answers came from the recording and 4 from this browser; 3 recorded ' +
      'ones were not asked for',
  );
  assert.match(unreached({ replay: { ...replay, exact: false } }), /older browser .*; record the page again$/);
  assert.equal(unreached({}), 'The replay did not reach this script');
});
