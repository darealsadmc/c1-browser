// What is said when a script did not run in the replay that should have traced it, or when its trace is not whole.
import assert from 'node:assert/strict';
import test from 'node:test';
import { runNotes, unreached } from '../src/trace-run.js';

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

test('a trace that is not whole says what ended it', () => {
  const same = { ...replay, same: true };
  assert.deepEqual(runNotes({ replay: same }), []);
  assert.match(runNotes({ replay: same, late: 120 }).join(), /^the replay was ended after 120 seconds, .* is missing$/);
  assert.match(
    runNotes({ replay: same, isBusy: true }).join(),
    /^the page was still busy when the replay ended, .* is missing$/,
  );
  const all = runNotes({
    killed: 'the browser did not close',
    late: 9,
    replay,
    made: { known: true, texts: 3, unmet: [4], unwatched: 0, left: 1 },
  });
  assert.equal(all.length, 5);
  assert.match(all[2], /left the recorded way/);
});
