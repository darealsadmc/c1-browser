// The charts of the C1 page: what a column stands for, what is in it, and what a press and the keys do.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { serveInterface } from '../scripts/interface.js';
import { asked, busyShop, visitOf } from './busy-shop.js';
import { serve, skip, start, until } from './c1-page.js';
import { Session } from '../src/session.js';
import { pageModule } from './page-files.js';
import { folderOf } from './vm-loop.js';

const { Counts, LENGTHS, lengthFor, lengthSaid, roundUp, scaleFor, timeSaid } = await pageModule('time-columns.js');
const { TYPES, typeOf } = await pageModule('request-kinds.js');
const { filterOf } = await pageModule('filter.js');
const { answerFacts } = await pageModule('answer-facts.js');

// The requests of a recording as the page has them.
function sendsOf(bytes) {
  const session = new Session();
  session.feed(bytes);
  const sends = session.items.filter((i) => i?.kind === 'send');
  return sends.map((i) => ({ ...i, ...answerFacts(session.raws.get(i.id) ?? i) }));
}

// --- What a column stands for
const SECOND = 1000;
const HOUR = 3600 * SECOND;

test('between 40 and 120 columns of a round length cover a visit of any time', () => {
  for (let long = 40; long < 24 * HOUR; long = Math.ceil(long * 1.07)) {
    const { length, count } = scaleFor({ from: 7, to: 7 + long, width: 1200 });
    assert.ok(LENGTHS.includes(length), `${long} ms in columns of ${length}`);
    assert.ok(count >= 40 && count <= 120, `${long} ms in ${count} columns`);
    assert.ok(long < length * count, 'the last moment has a column');
  }
  const short = [0, 3, 39].map((long) => scaleFor({ from: 0, to: long, width: 1200 }).count);
  assert.deepEqual(short, [40, 40, 40]);
  assert.ok(scaleFor({ from: 0, to: 300 * 24 * HOUR, width: 1200 }).count <= 120);
});

test('a visit that grows changes its columns only when its time doubled', () => {
  let scale;
  const changes = [];
  for (let to = 100; to < 100_000; to += 7) {
    const next = scaleFor({ from: 0, to, width: 1200 }, scale);
    if (next !== scale) changes.push(to);
    scale = next;
  }
  assert.ok(changes.length >= 8 && changes.length <= 11, changes.join());
  for (let n = 2; n < changes.length; n++) assert.ok(changes[n] >= 1.99 * changes[n - 1], changes.join());
  assert.notEqual(scaleFor({ from: 5, to: 20, width: 1200 }, scale), scale, 'another visit begins anew');
});

test('a time and a length are said as a person says them', () => {
  const said = {
    '0.000 s': [0, 5],
    '0.025 s': [25, 5],
    '1.05 s': [1050, 50],
    '1.0 s': [1000, 200],
    '12 s': [12_000, 2000],
    '1:05': [65_000, 5000],
    '2:05:00': [2 * HOUR + 300_000, 60_000],
  };
  for (const [words, [ms, step]] of Object.entries(said)) assert.equal(timeSaid(ms, step), words);
  assert.deepEqual([5, 200, 2000, 300_000, HOUR].map(lengthSaid), ['5 ms', '200 ms', '2 s', '5 min', '1 h']);
  assert.deepEqual([0, 1, 3, 11, 48, 50, 61, 101].map(roundUp), [1, 1, 3, 12, 50, 50, 80, 120]);
  assert.equal(lengthFor(600, 120), 10, 'of 5 ms there would be 120 and one for the end');
});

// --- What is in a column
const items = (...times) => times.map((at, id) => ({ id, at, kind: 'send' }));
const counted = (list, scale) => [...new Counts(1, () => 0).of(list, scale).totals];

test('an event on an edge is in the column that begins there', () => {
  const scale = scaleFor({ from: 100, to: 150, width: 1200 });
  assert.equal(scale.length, 1);
  const totals = counted(items(100, 100.9999, 101, 150), scale);
  assert.deepEqual([totals[0], totals[1], totals[50], totals.length], [2, 1, 1, 51]);
});

test('no event is in no column, one in one, and a gap of an hour stays empty', () => {
  const sum = (list) => list.reduce((a, b) => a + b, 0);
  assert.equal(sum(counted([], scaleFor({ from: 0, to: 1, width: 1200 }))), 0);
  assert.deepEqual(counted(items(0), scaleFor({ from: 0, to: 0, width: 1200 })).slice(0, 2), [1, 0]);
  const times = [0, 10, 20, HOUR, HOUR + 30];
  const scale = scaleFor({ from: 0, to: times.at(-1), width: 1200 });
  const totals = counted(items(...times), scale);
  assert.deepEqual(totals.filter(Boolean), [3, 2]);
  assert.equal(sum(totals), 5);
});

test('a list that grew is counted on, and another one from the start', () => {
  const scale = scaleFor({ from: 0, to: 100, width: 1200 });
  let looks = 0;
  const counts = new Counts(1, () => ((looks += 1), 0));
  const list = items(1, 2, 3);
  const sum = () => counts.totals.reduce((a, b) => a + b, 0);
  counts.of(list, scale, 'all');
  counts.of([...list, { at: 50 }], scale, 'all');
  assert.deepEqual([looks, sum()], [4, 4], 'only the new one');
  counts.of([list[0], { at: 9 }, list[2], { at: 50 }], scale, 'other');
  assert.deepEqual([looks, sum()], [8, 4]);
  counts.of(list.slice(1), scale, 'other');
  assert.equal(sum(), 2);
  counts.of(list, scale);
  counts.of(list, scale);
  assert.equal(sum(), 3, 'without a name nothing is counted twice');
});

test('the words of a type find the requests that the chart counts as that type', () => {
  const sends = sendsOf(busyShop());
  assert.equal(sends.length, asked().length);
  for (const [type, [, words]] of Object.entries(TYPES)) {
    const fits = filterOf(words);
    const ids = (isOne) => sends.filter(isOne).map((i) => i.id);
    assert.deepEqual(ids((i) => fits(i, 0)), ids((i) => typeOf(i) === type), type); // prettier-ignore
  }
  assert.ok(new Set(sends.map(typeOf)).size >= 6);
});

// --- On the page
async function opened(t, bytes, view, size = '1440,900') {
  const file = path.join(folderOf(t), 'a.c1rec');
  fs.writeFileSync(file, bytes);
  const server = await serveInterface(file);
  t.after(server.close);
  const browser = await start(t, { args: [`--window-size=${size}`] });
  const c1 = await browser.open(`${server.url}#${view}`);
  const [width, height] = size.split(',').map(Number);
  await c1.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await until('the view', () => c1(`document.querySelectorAll('#view .row, #view .answers').length`), Boolean);
  return c1;
}
const said = (id, name) => `document.getElementById('${id}')?.getAttribute('aria-${name}') ?? ''`;
const field = `document.getElementById('find').value`;
const rows = `document.querySelectorAll('#view [data-grid="network"] .row').length`;
const tip = `document.getElementById('tip').innerText`;
const facts = `document.querySelector('#view .facts').innerText`;
const key = (name, more = '') => `document.getElementById('strip-chart').dispatchEvent(new KeyboardEvent('keydown', { key: '${name}', bubbles: true ${more} }))`; // prettier-ignore
async function press(c1, selector) {
  await c1(`document.querySelector('${selector}').scrollIntoView({ block: 'center' })`);
  await c1(`document.querySelector('${selector}').click()`);
}

test('the overview says each number once, and a press on a part filters', { skip, timeout: 90_000 }, async (t) => {
  const c1 = await opened(t, busyShop(), 'Overview');
  const label = await until('the chart', () => c1(said('request-chart', 'label')), Boolean);
  const all = asked();
  const ofType = (...types) => all.filter(([, type]) => types.includes(type)).length;
  assert.equal(label, `requests over time, a column is 100 ms: Page 1, Script ${ofType('script')}, Data ${ofType('json') - 3}, Image ${ofType('image')}, Style 4, Other ${ofType('font') + 3}`); // prettier-ignore
  const numbers = await c1(`[...document.querySelectorAll('.number')].map((n) => n.querySelector('b').innerText + ' ' + n.querySelector('span').innerText)`); // prettier-ignore
  const wrong = all.filter(([, , , , , more]) => more?.status >= 400 || more?.error).length;
  assert.equal(numbers[0], `${all.length} Requests`);
  assert.match(
    numbers.find((s) => /Errors/.test(s)),
    new RegExp(`^${wrong} Errors`),
  );
  assert.match(numbers.at(-1), /^≥\d+ API calls/);
  const parts = await c1(`[...document.querySelectorAll('.answers .key-line button')].map((b) => [b.innerText.replace(/\\s+/g, ' ').trim(), b.dataset.query])`); // prettier-ignore
  const count = (fits) => all.filter(([, , , , , { status = 200, error } = {}]) => fits(status, error)).length;
  assert.deepEqual(
    parts.map(([text]) => Number(/ (\d+) /.exec(text)[1])),
    [count((s) => s === 200), 1, 5, 3, 2, 1],
  );
  for (const [text, query] of parts) {
    const fits = filterOf(query.slice('Network '.length));
    const found = sendsOf(busyShop()).filter((i) => fits(i, 0)).length;
    assert.equal(found, Number(/ (\d+) /.exec(text)[1]), query);
  }
  await press(c1, '.answers [data-query="Network status:4xx"]');
  await until('the five', () => c1(rows), (n) => n === 5); // prettier-ignore
  assert.equal(await c1(field), 'status:4xx');
  await c1(`[...document.querySelectorAll('#tabs button')].find((b) => b.textContent === 'Overview').click()`);
  await c1(
    `(() => { const f = document.getElementById('find'); f.value = 'status:4xx'; f.oninput({ target: f }); })()`,
  );
  await until('only these', () => c1(said('request-chart', 'label')), (s) => /: Data 5$/.test(s)); // prettier-ignore
});

test(
  'a press, a drag and the keys pick a time in Network, and Escape clears it',
  { skip, timeout: 90_000 },
  async (t) => {
    const c1 = await opened(t, busyShop(), 'Network');
    const shown = (n) => until(`${n} requests`, () => c1(facts), (s) => new RegExp(`\\b${n} request`).test(s) || n === undefined); // prettier-ignore
    const total = asked().length;
    const listed = () =>
      c1(`document.querySelector('#view [data-grid="network"]').style.height`).then((h) => parseFloat(h) / 24);
    await until('the chart', () => c1(said('strip-chart', 'label')), Boolean);
    assert.equal(await listed(), total);
    const box = await c1(`(({ left, top, width, height }) => ({ left, top, width, height }))(document.getElementById('strip-chart').getBoundingClientRect())`); // prettier-ignore
    const columns = Number(await c1(said('strip-chart', 'valuemax')));
    const at = (k) => box.left + ((k + 0.5) * box.width) / columns;
    const mouse = (type, k) => c1.send('Input.dispatchMouseEvent', { type, x: at(k), y: box.top + 20, button: type === 'mouseMoved' ? 'none' : 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 }); // prettier-ignore
    const within = (a, b) => asked().filter(([time]) => time >= a && time < b).length;

    await mouse('mouseMoved', 4);
    assert.match(await c1(tip), new RegExp(`^0\\.4 s – 0\\.5 s\\n${within(400, 500)} requests?\\s+per 100 ms`));
    await mouse('mousePressed', 4);
    await mouse('mouseReleased', 4);
    await until('one column', listed, (n) => n === within(400, 500));
    const escape = { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 };
    for (const type of ['keyDown', 'keyUp']) await c1.send('Input.dispatchKeyEvent', { type, ...escape });
    await until('all', listed, (n) => n === total);

    await mouse('mousePressed', 51);
    await mouse('mouseMoved', 56);
    await mouse('mouseReleased', 56);
    await until('a stretch', listed, (n) => n === within(5100, 5700));
    await c1(key('Escape'));
    await until('all again', listed, (n) => n === total);

    await c1(key('Home'));
    for (let n = 0; n < 2; n++) await c1(key('ArrowRight'));
    assert.match(await c1(said('strip-chart', 'valuetext')), /^0\.2 s – 0\.3 s: Script \d+, Style \d, Other 3$/);
    await c1(key('Enter'));
    await until('what the keys picked', listed, (n) => n === within(200, 300));
    await shown();
  },
);

test('a list at its end stays there when the page is drawn again', { skip, timeout: 90_000 }, async (t) => {
  const c1 = await opened(t, busyShop(), 'Network');
  const left = `(() => { const v = document.getElementById('view'); return v.scrollHeight - v.clientHeight - v.scrollTop; })()`;
  const wait = () => c1('new Promise((r) => setTimeout(r, 700)).then(() => 1)');
  await c1(`document.getElementById('view').scrollTop = 1e9`);
  await wait();
  await c1(`[...document.querySelectorAll('#view .row')].at(-2).click()`);
  await wait();
  await c1(`document.getElementById('view').scrollTop = 1e9`);
  await wait();
  await c1(`[...document.querySelectorAll('#view .row')].at(-3).click()`);
  await wait();
  assert.ok((await c1(left)) < 1, `${await c1(left)} px from the end`);
});

test('a recording with a single request has nothing of what it does not hold', { skip, timeout: 90_000 }, async (t) => {
  const c1 = await opened(t, visitOf([[0, 'page', 'https://shop.example/', 30, 900]]), 'Overview');
  assert.equal(await until('the chart', () => c1(said('request-chart', 'label')), Boolean), 'requests over time, a column is 1 ms: Page 1'); // prettier-ignore
  const titles = await c1(`[...document.querySelectorAll('.number > span')].map((n) => n.innerText)`);
  assert.deepEqual(titles, ['Requests', 'Down', 'Up', 'Hosts', 'Errors'], 'no calls of APIs are in it');
});

for (const size of ['1440,900', '1000,900', '380,900'])
  test(`the charts have room at ${size}`, { skip, timeout: 90_000 }, async (t) => {
    const c1 = await opened(t, busyShop(), 'Overview', size);
    await until('the chart', () => c1(said('request-chart', 'label')), Boolean);
    const over = await c1(`[...document.querySelectorAll('#view, #view .number, #view .key-line, #view .steps-chart, #view .steps-chart button, #view .block > header')].filter((n) => n.scrollWidth > n.clientWidth + 1).map((n) => n.className + ' ' + n.innerText.slice(0, 60))`); // prettier-ignore
    assert.deepEqual(over, []);
    const inFirst = `(() => { const all = [...document.querySelectorAll('.number')].map((n) => Math.round(n.getBoundingClientRect().top)); return all.filter((top) => top === all[0]).length; })()`;
    assert.equal(await c1(inFirst), size.startsWith('380') ? 2 : 6);
  });

// --- While a site goes on
const SITE = {
  '/': ['text/html', '<!doctype html><title>t</title><link rel=icon href="data:,"><script src="/busy.js"></script>'],
  '/busy.js': [
    'text/javascript',
    `let n = 0; const begin = performance.now();
setInterval(() => { while (n < (performance.now() - begin) / 10) { n++; fetch('/more').then((r) => r.text()); } }, 10);`,
  ],
  '/more': ['text/plain', 'ok'],
};
// In the page: each frame for a while, and how the chart is called at it.
const WATCH = `(async () => {
  const chart = document.querySelector('#request-chart') ?? document.getElementById('strip-chart');
  const frames = [], names = []; let last = performance.now();
  for (const end = last + 5000; performance.now() < end; ) {
    await new Promise(requestAnimationFrame);
    const now = performance.now(); frames.push(now - last); last = now;
    const name = chart.getAttribute('aria-label'); if (name !== names.at(-1)) names.push(name);
  }
  return { frames, names };
})()`;
test('a hundred requests a second grow the columns in place', { skip, timeout: 120_000 }, async (t) => {
  const home = await serve(t, SITE);
  const browser = await start(t);
  await browser.open(`${home}/`);
  for (const view of ['Network', 'Overview']) {
    const c1 = await browser.open(`chrome://c1/#${view}`);
    const id = view === 'Network' ? 'strip-chart' : 'request-chart';
    await until('requests', () => c1(said(id, 'label')), (s) => /\d\d\d|K/.test(s)); // prettier-ignore
    const { frames, names } = await c1(WATCH);
    const sorted = frames.toSorted((a, b) => a - b);
    const share = (part) => sorted[Math.floor(sorted.length * part)].toFixed(1);
    const lengths = new Set(names.map((name) => /is (.*?):/.exec(name)[1]));
    t.diagnostic(`${view}: ${frames.length} frames in 5 s, half under ${share(0.5)} ms, 95% under ${share(0.95)} ms, the longest ${share(0.9999)} ms; the chart changed ${names.length} times, columns of ${[...lengths].join(', ')}`); // prettier-ignore
    assert.ok(names.length > 10, 'it goes on');
    const numbers = names.map((name) => Number(/Data ([\d,]+)/.exec(name)?.[1].replaceAll(',', '')));
    assert.ok(numbers.length > 10 && !numbers.some((n, k) => n < numbers[k - 1]), 'never fewer');
    // As many requests come in each second, so the time doubled as often as their number.
    const doubled = Math.log2(numbers.at(-1) / numbers[0]);
    assert.ok(lengths.size <= 2 + doubled, `${[...lengths].join()} in ${numbers[0]} to ${numbers.at(-1)}`);
    await c1.close();
  }
});
