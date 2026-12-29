// The filter in Diff, written in its rows with a real mouse and keys: it knows the fields of both recordings.
import assert from 'node:assert/strict';
import test from 'node:test';
import { skip, until } from './c1-page.js';
import { openRecording, the } from './hands.js';
import { Site } from './shop.js';

function recording(kinds, width) {
  const site = new Site();
  const at = site.script('https://cdn.example/a.js', 'function look(){return screen.width}');
  site.read(at(1), 'Screen', 'get width', width);
  for (const kind of kinds)
    site.request(at(1), 'https://a.example/in', { method: 'POST', body: JSON.stringify({ event: { kind } }) });
  return site.end();
}

test('Diff leaves the rows that fit the filter, in both recordings', { skip, timeout: 90000 }, async (t) => {
  const others = [recording(['start', 'ended'], 1280)];
  const { c1, choose, click, write } = await openRecording(t, recording(['start', 'move'], 1920), 'Diff', { others });
  const rows = () => c1(`[...document.querySelectorAll('#view .row[data-is]')].map((r) => r.innerText.replace(/\\s+/g, ' '))`); // prettier-ignore
  const listed = (...signs) =>
    until(`rows ${signs}`, rows, (r) => r.length === signs.length && signs.every((s) => r.some((x) => s.test(x))));
  const field = () => c1(`document.getElementById('find').value`);
  const kept = await until(
    'the kept one',
    () => c1(`[...document.querySelectorAll('[data-side=b] option')].filter((o) => o.value.startsWith('kept')).map((o) => o.text)`),
    (all) => all.length === 2,
  ); // prettier-ignore
  await choose(the('[data-side=b]'), kept.toSorted().at(-1));
  await listed(/width/, /a\.example/);

  // A row of the filter, from nothing: the field that only the second recording has.
  await click(the('#rowed'));
  await click(the('.filter-foot button', 'Add row'));
  await choose(the('.filter-row .field'), 'anywhere');
  await choose(the('.filter-row .how'), 'has the field');
  await write(the('.filter-row .value'), 'sent:$.event.kind=ended');
  await listed(/a\.example/);
  assert.equal(await field(), 'sent:$.event.kind=ended');
  await write(the('.filter-row .value'), 'sent:$.event.kind=move');
  await listed(/a\.example/);

  // The same call was made in both, so nothing is left, and the table says what emptied it.
  await write(the('.filter-row .value'), 'sent:$.event.kind=start');
  await listed();
  const said = await until('the reason', () => c1(`document.getElementById('view').innerText`), (s) => /No difference/.test(s)); // prettier-ignore
  assert.match(said, /No difference \(filter sent:\$\.event\.kind=start\)/);
  await click(the('.filter-row input[type="checkbox"]'));
  await listed(/width/, /a\.example/);

  // Another row beside it, and the switch of the first one stays off.
  await click(the('.filter-foot button', 'Add row'));
  await choose(the('.filter-row:nth-child(2) .field'), 'api');
  await write(the('.filter-row:nth-child(2) .value'), 'Screen');
  await listed(/width/);
  assert.equal(await field(), 'api:Screen');
  assert.equal(await c1(`document.querySelector('.filter-row input').checked`), false);

  // Kept under a name, taken away, and there again.
  await write(the('.filter-foot .name'), 'Screen only');
  await click(the('.filter-foot form button', 'Keep'));
  await click(the('.filter-row:nth-child(2) button', '×'));
  await listed(/width/, /a\.example/);
  await click(the('.filter-foot .pin button', 'Screen only'));
  await listed(/width/);
});
