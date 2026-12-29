// What single windows of C1 show and copy, checked against the known recording of full-visit.js.
import assert from 'node:assert/strict';
import test from 'node:test';
import { skip, until } from './c1-page.js';
import { ask, mouseOf, placeOf, wait, windows } from './every-window.js';

test('one window after another', { skip, timeout: 120_000 }, async (t) => {
  const { open } = await windows(t);
  const at = async (name) => {
    const place = placeOf(name);
    const o = await open(place);
    const rows = () => ask(o.c1, 'rows', place.list);
    await wait(300);
    return { ...o, rows, mouse: mouseOf(o.c1) };
  };

  for (const name of ['Breakpoints', 'Agents'])
    await t.test(
      `${name}: the time of an event counts from the beginning of the visit, also when no other view was open`,
      async () => {
        const { c1, rows, mouse } = await at(name);
        await mouse.press((await rows())[2].at);
        const said = await until('the event', () => ask(c1, 'said'), (s) => /\nt\n/.test(s)); // prettier-ignore
        assert.match(said, /\nt\n[23]\.\d{4} s 08:00:0[23]\.\d{3}\n/);
        await c1.close();
      },
    );

  await t.test('Search: marked rows with source text in them are copied as one line each', async () => {
    const { c1, rows, mouse } = await at('Search');
    const all = await rows();
    await mouse.drag(all[1].at, all[3].at);
    const copied = await ask(c1, 'copied');
    assert.match(copied, /return a \+ 1;/, 'the text itself is in it');
    assert.equal(copied.split('\n').length, 3);
    await c1.close();
  });

  await t.test('Recordings: the address names the view that is shown', async () => {
    const { c1, rows, mouse } = await at('Recordings');
    await mouse.press((await rows())[2].at);
    await until('its Overview', () => c1("document.getElementById('view').innerText"), (s) => /API surface/.test(s)); // prettier-ignore
    assert.equal(await ask(c1, 'view'), 'Overview');
    await c1.close();
  });
});
