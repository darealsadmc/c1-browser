// What single windows of C1 show and copy, checked against the known recording of full-visit.js.
import assert from 'node:assert/strict';
import test from 'node:test';
import { skip, until } from './c1-page.js';
import { ask, mouseOf, placeOf, wait, windows } from './every-window.js';
import { the } from './hands.js';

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

  await t.test('Fingerprint: the end of a name is seen, as it says which call it is', async () => {
    const { c1 } = await at('Fingerprint');
    const names =
      await c1(`[...document.querySelectorAll('[data-grid="questions"] .row')].slice(2, 12).map((r) => r.children[1])
      .map((e) => ({ text: e.textContent, isWhole: e.scrollWidth <= e.clientWidth }))`);
    assert.equal(names.length, 10);
    for (const { text, isWhole } of names) assert.ok(isWhole && /Parameter$/.test(text), text);
    await c1.close();
  });

  await t.test('Recordings: the address names the view that is shown', async () => {
    const { c1, rows, mouse } = await at('Recordings');
    await mouse.press((await rows())[2].at);
    await until('its Overview', () => c1("document.getElementById('view').innerText"), (s) => /API surface/.test(s)); // prettier-ignore
    assert.equal(await ask(c1, 'view'), 'Overview');
    await c1.close();
  });
  await t.test('VM: names of values that differ look different beside an open pane', async () => {
    const { c1, rows, mouse, key } = await at('VM, state');
    await mouse.press((await rows())[2].at);
    await until('the pane', () => ask(c1, 'said'), (s) => /Made by/.test(s)); // prettier-ignore
    const seen = await until('the narrow list', () => c1(SEEN), (all) => all.length > 10 && all.every((n) => n.isWhole)); // prettier-ignore
    assert.equal(new Set(seen.map((n) => n.text)).size, seen.length, JSON.stringify(seen.slice(0, 5)));
    assert.match(await c1("document.getElementById('detail').innerText"), /Made by 1 instruction\n/);
    await key('Escape');
    await c1.close();
  });
});

// The names in the list of values, and whether a name is seen to its end.
const SEEN = `[...document.querySelectorAll('[data-grid="vm-state"] .row > :first-child')]
  .map((e) => ({ text: e.textContent, isWhole: e.scrollWidth <= e.clientWidth }))`;

test('Network in a window of 360 px: the filter and the path have room', { skip, timeout: 60_000 }, async (t) => {
  const { open } = await windows(t, { size: [500, 700] });
  const { c1, click, type } = await open(placeOf('Network'));
  await c1.send('Emulation.setDeviceMetricsOverride', { width: 360, height: 700, deviceScaleFactor: 1, mobile: false });
  await wait(500);
  const width = (id) => c1(`document.getElementById('${id}').clientWidth`);
  assert.ok((await width('find')) >= 100, `the filter has ${await width('find')} px`);
  const path = await c1(
    "document.querySelector('[data-grid=network] .row:nth-child(3) .with-small').closest('[role=cell]').clientWidth",
  );
  assert.ok(path >= 110, `the path has ${path} px`);
  await click(the('#find'));
  await type('part01');
  assert.ok((await width('find')) >= 220, `with the cursor in it the filter has ${await width('find')} px`);
});
