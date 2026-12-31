// A page that sends the same thing twice. payload, extract and rebuild tell of the request that was asked for, and a
// replay that ends early may not lose it (#168).
import assert from 'node:assert/strict';
import test from 'node:test';
import { chosenOf } from '../src/equal-requests.js';
import { searchSender } from '../src/payload-verbs.js';

test('the text of the request that was asked for is taken, or nobody is sure', () => {
  const hand = (to, n) => ({ to, n });
  const made = hand('JSON.stringify', 0);
  const all = [made, hand('Window.fetch', 1), made, hand('Window.fetch', 2)];
  assert.deepEqual(chosenOf(all, { number: 1, of: 1 }), {}, 'the only one: as always');
  assert.equal(chosenOf(all, { number: 1, of: 2 }).chosen.n, 1);
  assert.equal(chosenOf(all, { number: 2, of: 2 }).chosen.n, 2);
  assert.equal(chosenOf(all, { number: 2, of: 3 }).chosen.n, 2, 'the trace ended after it');
  for (const which of [
    { number: 3, of: 3 },
    { number: 0, of: 2 },
  ])
    assert.ok(chosenOf(all, which).isUnsure);
  assert.ok(chosenOf([made, made], { number: 1, of: 2 }).isUnsure, 'only how it was written');
  assert.ok(chosenOf([...all, all[1]], { number: 1, of: 2 }).isUnsure, 'more than were sent');
});

// What a replay with `until` and one without it have: 'sent' is what the script handed out.
async function searched(cut, whole, { placeOf } = {}) {
  const runs = [];
  const records = async (name, { until }) => {
    runs.push(until ? 'cut' : 'whole');
    const records = until ? cut : whole;
    if (records instanceof Error) throw records;
    return { records, threads: 1, notes: [], isCut: Boolean(until), isMet: until ? true : undefined };
  };
  const look = (list, which) => (list.includes('sent') ? { handed: { to: 'fetch' }, isUnsure: which?.isOpen } : {});
  const found = await searchSender({ records }, '1', [{ number: 7 }], look, { until: { key: '1' }, placeOf });
  return { runs, found };
}
test('a script that was not seen sending it before the early end runs for the whole time', async () => {
  const { runs, found } = await searched([], ['sent']);
  assert.deepEqual(runs, ['cut', 'whole']);
  assert.ok(found.handed);
  assert.match(found.notes.join(), /replayed twice/);
  const never = Object.assign(new Error('The replay did not reach this script'), { isCut: true });
  assert.ok((await searched(never, ['sent'])).found.handed, 'also when it had not begun');
  const missed = await searched([], []);
  assert.match(missed.found.missed[0].notes.join(), /replayed twice/);
});
test('one replay is enough when it was seen, or when it failed for another reason', async () => {
  const { runs, found } = await searched(['sent'], ['sent']);
  assert.deepEqual([runs, found.notes], [['cut'], []]);
  const broken = await searched(new Error('no browser'), ['sent']);
  assert.deepEqual([broken.runs, broken.found.missed[0].failed], [['cut'], 'no browser']);
});
test('it is said when nobody knows which of several it is', async () => {
  const placeOf = () => ({ number: 2, of: 3, isOpen: true });
  const { runs, found } = await searched(['sent'], ['sent'], { placeOf });
  assert.deepEqual(runs, ['cut', 'whole']);
  assert.match(found.notes.join(), /3 requests with the same address/);
});
test('what the short replay showed is not lost when the long one shows nothing', async () => {
  const placeOf = () => ({ number: 2, of: 3, isOpen: true });
  const { runs, found } = await searched(['sent'], [], { placeOf });
  assert.deepEqual(runs, ['cut', 'whole']);
  assert.ok(found.handed);
  assert.match(found.notes.join(), /3 requests with the same address/);
});
test('a script that did not send it costs no long replay when the next one did', async () => {
  const runs = [];
  const traces = (sender) => ({
    records: async (name, { until }) => {
      runs.push(`${name} ${until ? 'cut' : 'whole'}`);
      const isSent = name === sender.name && (!until || sender.isEarly);
      return { records: isSent ? ['sent'] : [], threads: 1, notes: [], isCut: Boolean(until), isMet: until && true };
    },
  });
  const look = (list) => (list.length ? { handed: { to: 'fetch' } } : {});
  const search = (sender) => {
    runs.length = 0;
    const scripts = [{ number: 7 }, { number: 8 }];
    return searchSender(traces(sender), '1', scripts, look, { until: { key: '1' } });
  };
  assert.equal((await search({ name: '1:8', isEarly: true })).number, 8);
  assert.deepEqual(runs, ['1:7 cut', '1:8 cut']);
  assert.equal((await search({ name: '1:8' })).number, 8);
  assert.deepEqual(runs, ['1:7 cut', '1:8 cut', '1:7 whole', '1:8 whole']);
  assert.deepEqual(
    (await search({ name: 'none' })).missed.map(({ script }) => script),
    [7, 8],
  );
});
