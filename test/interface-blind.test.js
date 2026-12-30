// What a recording cannot tell stands on the C1 page wherever nothing could be taken for "the page did not do it": in
// the Overview, under a search and a filter that found nothing, and at an API of which there is no call.
import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { skip, until } from './c1-page.js';
import { openRecording, the } from './hands.js';
import { AGENT, HOME, Site } from './shop.js';

const EXACT = 1; // The engine says the last numbers of its counters
const wide = (length, unit) => `first part of ${length} ${unit}`;

// Calls only counted or told in part, and values of which only the beginning is there: a text, and bytes as argument.
function blind(flags = EXACT) {
  const site = new Site(HOME, { flags });
  const at = site.script('https://shop.example/a.js', 'function go(k){ return self[k] }\nfunction draw(){}');
  site.read(at(1), 'Navigator', 'get userAgent', AGENT);
  site.add('ApiCall', { api: 'Window', name: 'atob', total: 64 });
  site.add('ApiCall', { api: 'Document', name: 'createElement', total: 128 });
  site.read(at(1), 'Performance', 'now', 1.5);
  site.add('ApiCall', { api: 'Performance', name: 'now', total: 4096 });
  const picture = 'data:image/png;base64,'.padEnd(1024, 'A');
  site.read(at(2), 'HTMLCanvasElement', 'toDataURL', picture, { kind: `string, ${wide(90000, 'characters')}` });
  const bytes = { value: Buffer.alloc(1024, 7), kind: `object Uint8Array, ${wide(70000, 'bytes')}` };
  site.read(at(2), 'SubtleCrypto', 'digest', 'object Promise', { kind: 'object Promise', args: [bytes] });
  return site.end();
}
// Everything it did is there.
function whole() {
  const site = new Site(HOME, { flags: EXACT });
  const at = site.script('https://shop.example/a.js', 'function go(){ return navigator.userAgent }');
  site.read(at(1), 'Navigator', 'get userAgent', AGENT);
  site.request(at(1), HOME, { answer: 'ok' });
  return site.end();
}
const COUNTED = ['counted Document.createElement 128 0', 'counted Window.atob 64 0'];
const ALL = [
  ...COUNTED,
  'in part Performance.now 4,096 1',
  'cut HTMLCanvasElement.toDataURL 1 90,000',
  'cut SubtleCrypto.digest 1 70,000',
];
const ROWS = `(() => {
  const list = document.querySelector('[data-grid="blind"]');
  list?.scrollIntoView();
  return [...(list?.querySelectorAll('.row') ?? [])].map((r) => r.innerText.replace(/\\s+/g, ' ').trim());
})()`;
const rowsOf = (c1) => () => c1(ROWS);
const isFull = (rows) => rows.length === ALL.length;

test('the Overview lists what was only counted, told in part or cut', { skip, timeout: 60000 }, async (t) => {
  const { c1, click } = await openRecording(t, blind(), 'Overview');
  assert.deepEqual(await until('the rows', rowsOf(c1), isFull), ALL);
  const head = await c1(`${the('#view section header', 'Not recorded')}.innerText`);
  assert.match(head, /4,287 calls only counted +2 values cut/);

  // Of one that was told in part the calls are shown, and of one that was only counted that there are none.
  const detail = () => c1(`document.getElementById('detail').innerText.replace(/\\s+/g, ' ')`);
  await click(the('[data-grid="blind"] .row', 'toDataURL'));
  await until('the cut value', detail, (s) => /toDataURL.*first 1024 of 90000 characters/.test(s));
  await click(the('[data-grid="blind"] .row', 'atob'));
  await until('its number', detail, (s) => /Window\.atob.*calls ≥64 calls with caller 0/.test(s));
  assert.doesNotMatch(await detail(), /toDataURL|Values|Call sites/);
});

test('a search without a result says what could hide it, the APIs of that name first', { skip, timeout: 60000 }, async (t) => {
  const { c1, write } = await openRecording(t, blind(), 'Search');
  await write(the('#everywhere'), 'ATOB');
  const named = [COUNTED[1], COUNTED[0], ...ALL.slice(2)];
  assert.deepEqual(await until('the rows', rowsOf(c1), isFull), named);
  await write(the('#everywhere'), 'Example/1.0');
  await until('a result', () => c1(`document.querySelectorAll('[data-grid="search"] .row').length`), (n) => n > 0); // prettier-ignore
  assert.deepEqual(await rowsOf(c1)(), []);
}); // prettier-ignore

for (const view of ['Trace', 'API', 'Network', 'Execution']) {
  test(`${view}: a filter that fits nothing says it too`, { skip, timeout: 60000 }, async (t) => {
    const { c1, write } = await openRecording(t, blind(), view);
    await write(the('#find'), 'api:nothing-has-this-name');
    assert.deepEqual(await until('the rows', rowsOf(c1), isFull), ALL);
  });
}

test('a recording that holds everything says nothing', { skip, timeout: 60000 }, async (t) => {
  const { c1, write } = await openRecording(t, whole(), 'Overview');
  await until('the hosts', () => c1(`document.querySelectorAll('[data-grid="hosts"] .row').length`), (n) => n > 0); // prettier-ignore
  await write(the('#find'), 'nothing-has-this-text');
  await until(
    'no events',
    () => c1(`document.getElementById('view').innerText`),
    (s) => /No events/.test(s),
  );
  await setTimeout(1000);
  assert.doesNotMatch(await c1(`document.getElementById('view').innerText`), /Not recorded/);
});

test('numbers that are only least numbers are named first', { skip, timeout: 60000 }, async (t) => {
  const { c1 } = await openRecording(t, blind(0), 'Overview', { size: [420, 900] });
  const [first, ...rest] = await until('the rows', rowsOf(c1), (rows) => rows.length === ALL.length + 1);
  assert.match(first, /^lost The numbers of calls in 1 process are least .* 1$/);
  assert.deepEqual(rest.map((row) => row.split(' ')[0]), ['counted', 'counted', 'in', 'cut', 'cut']); // prettier-ignore
});
