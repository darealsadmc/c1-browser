// The views count groups of events in place of the events. The numbers have to be those of counting each event.
import assert from 'node:assert/strict';
import test from 'node:test';
import { callsIn, differentIn } from '../src/counts.js';
import { pageModule } from './page-files.js';

const { reading } = await pageModule('format.js');
const { differentAnswers, forgetEvents, groupOf, knowEvents, tally } = await pageModule('event-groups.js');

const place = (n) => ({ script: n % 3, url: `https://a.example/${n % 3}.js`, fn: `f${n % 4}`, line: n % 5, column: 1 });
const itemsOf = (count) =>
  Array.from({ length: count }, (_, n) => {
    const id = n + 1;
    if (n % 13 === 0) return { id, kind: 'send', method: 'GET', url: `https://b.example/${n}`, who: place(n) };
    if (n % 17 === 0) return { id, kind: 'run', ms: n % 9, count: 2, who: place(n) };
    const value = [undefined, 'one', 'two', 'long…', 'long…', 'long…'][n % 6];
    const digest = value === 'long…' && n % 5 ? `d${n % 7}` : undefined;
    const how = n % 4 ? 'read' : 'kept reading';
    return { id, kind: 'take', how, name: `Api.${n % 7}`, value, digest, count: (n % 3) + 1, who: n % 8 ? place(n) : undefined }; // prettier-ignore
  });
const sum = (list, of) => list.reduce((n, i) => n + (of(i) ?? 0), 0);

for (const areReplaced of [true, false])
  test(`groups give the numbers of the single events, ${areReplaced ? 'known before' : 'looked at anew'}`, () => {
    forgetEvents({ areReplaced });
    const all = itemsOf(2000);
    knowEvents(all);
    for (const items of [all, all.filter((i) => i.id % 3), [], all.slice(500, 502)]) {
      const { groups, rest } = tally(items);
      const byGroup = Map.groupBy(items, groupOf);
      assert.deepEqual(groups.map((g) => g.of), [...byGroup.keys()]); // prettier-ignore
      for (const { of, first, last, at, n, calls, times, ms } of groups) {
        const list = byGroup.get(of);
        assert.deepEqual([first, last, items[at], n], [list[0], list.at(-1), list.at(-1), list.length]);
        assert.deepEqual([calls, times, ms], [callsIn(list), sum(list, (i) => i.count ?? 1), sum(list, (i) => i.ms)]);
      }
      assert.deepEqual(rest.send ?? [], items.filter((i) => i.kind === 'send')); // prettier-ignore
      const takes = Map.groupBy(items.filter((i) => i.kind === 'take'), reading); // prettier-ignore
      const answers = differentAnswers(items);
      for (const [name, list] of takes) assert.equal(answers.get(name) ?? 0, differentIn(list), name);
    }
  });

test('only the same call from the same place has the same site', () => {
  forgetEvents({ areReplaced: true });
  const call = { id: 1, kind: 'take', how: 'read', name: 'A.b', group: 'One', who: place(1) };
  const siteOf = (more) => groupOf({ ...call, ...more }).site;
  assert.equal(siteOf({ id: 2, group: 'Two', value: 'x' }), siteOf());
  for (const more of [{ name: 'A.c' }, { how: 'set' }, { who: { ...place(1), line: 9 } }, { who: undefined }])
    assert.notEqual(siteOf({ id: 3, ...more }), siteOf(), JSON.stringify(more));
});

test('an event that changed goes to another group', () => {
  forgetEvents({ areReplaced: true });
  const item = { id: 1, kind: 'take', how: 'read', name: 'A.b', value: 'x' };
  knowEvents([item]);
  const later = { ...item, name: 'A.c', value: 'y' };
  assert.notEqual(groupOf(later), groupOf(item));
  assert.deepEqual([...differentAnswers([later])], [['A.c', 1]]);
});
