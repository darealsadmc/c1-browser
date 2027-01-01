// What the Network view of the C1 page says came back, in our own browser and with our own servers.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { serveInterface } from '../scripts/interface.js';
import { answeringSites } from './answering-sites.js';
import { skip, start, until } from './c1-page.js';
import { Site } from './shop.js';
import { folderOf } from './vm-loop.js';

// What a cell says, by the title of its column, for the request whose row has this text.
const cell = (row, title) => `(() => {
  const at = [...document.querySelectorAll('#view .head button')].findIndex((b) => b.innerText.startsWith('${title}'));
  const row = [...document.querySelectorAll('#view .row')].find((r) => r.innerText.includes('${row}'));
  return row && at >= 0 ? row.children[at].innerText : null;
})()`;
const pick = (row) =>
  `[...document.querySelectorAll('#view .row')].find((r) => r.innerText.includes('${row}')).click()`;
const head = `document.querySelector('.request-head .labels')?.innerText ?? ''`;

test('Network shows the code of an answer that the page did not get', { skip, timeout: 120_000 }, async (t) => {
  const sites = await answeringSites(t);
  const browser = await start(t, { args: ['--window-size=1400,900'] });
  await browser.open(`${sites.home}/`);
  await sites.done;
  const c1 = await browser.open('chrome://c1/#Network');
  await until('the last request', () => c1(cell('/done', 'Code')), (s) => s === '200'); // prettier-ignore
  const codes = {
    '/401': '401',
    '/slow-403': '403',
    '/500': '500',
    '/refused': '—',
    '/unknown': '—',
  };
  for (const [row, code] of Object.entries(codes)) assert.equal(await c1(cell(row, 'Code')), code, row);
  const states = { '/401': '', '/slow-403': 'ERR_FAILED', '/refused': 'ERR_CONNECTION_REFUSED' };
  for (const [row, state] of Object.entries(states)) assert.equal(await c1(cell(row, 'State')), state, row);
  await c1(pick('/slow-403'));
  await until('the open request', () => c1(head), (s) => /403 Forbidden · ERR_FAILED/.test(s)); // prettier-ignore
  await c1(pick('/refused'));
  await until('the other request', () => c1(head), (s) => /ERR_CONNECTION_REFUSED/.test(s)); // prettier-ignore
});

// A finished recording with every kind of end, opened as a file.
const FROM = 'https://shop.example';
function everyEnd() {
  const site = new Site(`${FROM}/`);
  const at = site.script(`${FROM}/a.js`, 'function ask() {}');
  const got = 'content-type: application/json\n';
  const asks = (to, more) => site.request(at(1), to, { got, ...more });
  asks(`${FROM}/fine`, {});
  asks(`${FROM}/login`, { status: 401 });
  const headers = 'sec-fetch-mode: cors\nsec-fetch-site: cross-site\n';
  asks('https://api.example/denied', { status: 403, error: 2, headers });
  asks(`${FROM}/style.css`, { status: 404, got: 'content-type: text/css\n' });
  asks(`${FROM}/broken`, { status: 500 });
  asks(`${FROM}/unknown`, { status: 0, error: 105, got: '' });
  return site.end();
}
async function opened(t, size, view = 'Network', recording = everyEnd()) {
  const file = path.join(folderOf(t), 'a.c1rec');
  fs.writeFileSync(file, recording);
  const server = await serveInterface(file);
  t.after(server.close);
  const browser = await start(t, { args: [`--window-size=${size}`] });
  const c1 = await browser.open(`${server.url}#${view}`);
  await until('the recording', () => c1(`document.querySelectorAll('#view .row').length`), (n) => n >= 6); // prettier-ignore
  return c1;
}
const paths = `[...document.querySelectorAll('#view [data-grid="network"] .row')].map((r) => /\\/[a-z.]+/.exec(r.innerText.replace(/^.*?example/s, ''))?.[0])`;
const chips = `[...document.querySelectorAll('#view .chips button')].map((b) => [b.innerText.replace(/\\s+/g, ' '), b.getAttribute('aria-pressed') === 'true'])`;
const press = (title) =>
  `[...document.querySelectorAll('#view .chips button')].find((b) => b.innerText.startsWith('${title}')).click()`;
const field = `document.getElementById('find').value`;
const titles = `[...document.querySelectorAll('#view .head button')].map((b) => b.innerText.trim())`;

test('the buttons for what came back are words of the filter field', { skip, timeout: 60_000 }, async (t) => {
  const c1 = await opened(t, '1400,900');
  const listed = (n) => until(`${n} requests`, () => c1(paths), (p) => p.length === n); // prettier-ignore
  const counts = async () => (await c1(chips)).map(([text]) => text).filter((s) => /xx|Net|No answer/.test(s));
  const all = ['2xx 1', '4xx 3', '5xx 1', 'Net error 2', 'No answer 1'];
  assert.deepEqual(await counts(), all);
  await c1(press('4xx'));
  await listed(3);
  assert.equal(await c1(field), 'status:4xx');
  assert.deepEqual(await counts(), all, 'the others say what a press would show');
  assert.ok((await c1(chips)).some(([text, on]) => text.startsWith('4xx') && on));
  await c1(press('JSON'));
  assert.deepEqual(await listed(2), ['/login', '/denied'], 'a kind and a code together');
  await c1(press('Net error'));
  assert.deepEqual(await listed(1), ['/denied']);
  assert.equal(await c1(field), 'error:*');
  await c1(press('Net error'));
  await listed(4);
  assert.equal(await c1(field), '');
});

test('a code has its state, and its tooltip the facts beside it', { skip, timeout: 60_000 }, async (t) => {
  const c1 = await opened(t, '1400,900');
  const marked = (row) =>
    c1(`(() => {
      const row = [...document.querySelectorAll('#view .row')].find((r) => r.innerText.includes('${row}'));
      return [...row.querySelectorAll('[data-state]:not(.dot)')].map((n) => [n.innerText, n.dataset.state]);
    })()`);
  assert.deepEqual(await marked('/fine'), [['200', '2xx']]);
  assert.deepEqual(await marked('/denied'), [['403', '4xx'], ['ERR_FAILED', 'error']]); // prettier-ignore
  assert.deepEqual(await marked('/unknown'), [['—', 'error'], ['ERR_NAME_NOT_RESOLVED', 'error']]); // prettier-ignore
  const about = await c1(`document.querySelector('#view [title*="403 Forbidden · ERR_FAILED"]').title`);
  assert.match(about, /^403 Forbidden · ERR_FAILED\nnet error -2\n/);
  assert.match(about, /sec-fetch-mode: cors, sec-fetch-site: cross-site; no access-control-allow-origin$/);
  const shown = await c1(titles);
  assert.deepEqual(shown.slice(shown.indexOf('Code'), shown.indexOf('Code') + 5), ['Code', 'Method', 'Host', 'Path', 'State']); // prettier-ignore
  assert.ok(shown.includes('Duration') && !shown.includes('Time') && !shown.includes('Status'));
});

test('in a narrow window the code stays and the head says the error', { skip, timeout: 60_000 }, async (t) => {
  const c1 = await opened(t, '500,900');
  const shown = await c1(titles);
  assert.ok(shown.includes('Code') && !shown.includes('State'), shown.join());
  assert.equal(await c1(cell('denied', 'Code')), '403');
  assert.equal(await c1(cell('unknown', 'Code')), 'ERR_NAME_NOT_RESOLVED');
  const title = await c1(
    `document.querySelector('#view .row [title^="ERR_NAME"] > [data-state="error"]').parentElement.title`,
  );
  assert.match(
    title,
    /^ERR_NAME_NOT_RESOLVED\nnet error -105/,
    'name and number, as the cell has no room for all of it',
  );
  assert.doesNotMatch(await c1(`document.getElementById('view').innerText`), /\bfailed\b/i);
  await c1(pick('denied'));
  await until('the open request', () => c1(head), (s) => /403 Forbidden · ERR_FAILED/.test(s)); // prettier-ignore
});

test(
  'the hosts of the overview count codes and errors apart, and a number opens them',
  { skip, timeout: 60_000 },
  async (t) => {
    const c1 = await opened(t, '1400,900', 'Overview');
    await c1(`document.querySelector('#view [data-grid="hosts"]').scrollIntoView()`);
    await until('the hosts', () => c1(`document.querySelectorAll('#view [data-grid="hosts"] .row').length`), (n) => n === 2); // prettier-ignore
    const number = (title) => `(() => {
    const grid = document.querySelector('#view [data-grid="hosts"]').closest('.grid');
    const at = [...grid.querySelectorAll('.head button')].findIndex((b) => b.innerText.trim() === '${title}');
    return [...grid.querySelectorAll('.row')].find((r) => r.dataset.query.includes('shop.example')).children[at];
  })()`;
    const said = ['4xx', '5xx', 'Net'].map((title) => c1(`${number(title)}.innerText`));
    assert.deepEqual(await Promise.all(said), ['2', '1', '1']);
    await c1(`${number('4xx')}.querySelector('[data-query]').click()`);
    assert.deepEqual(await until('them', () => c1(paths), (p) => p.length === 2), ['/login', '/style.css']); // prettier-ignore
    assert.equal(await c1(field), 'host:=shop.example status:4xx');
  },
);

// Hosts of four parties and errors with long names, and every kind of error at one of them.
const HOSTS = ['guard.shop.example', 'static.shop-cdn.example', 'metrics.ads.example', 'challenges.cloudflare.com'];
const ERRORS = { 102: 'ERR_CONNECTION_REFUSED', 105: 'ERR_NAME_NOT_RESOLVED', 354: 'ERR_CONTENT_LENGTH_MISMATCH' };
function longNames(more = []) {
  const site = new Site(`${FROM}/`);
  const at = site.script(`${FROM}/a.js`, 'function ask() {}');
  for (const name of [...HOSTS, ...more]) site.request(at(1), `https://${name}/api/list`, { answer: 'x'.repeat(4000) });
  for (const status of [403, 500])
    site.request(at(1), `https://${HOSTS[0]}/no`, { status, body: 'x'.repeat(70000), answer: 'x'.repeat(90000) });
  for (const error of Object.keys(ERRORS)) site.request(at(1), `https://${HOSTS[0]}/e`, { status: error === '354' ? 200 : 0, error }); // prettier-ignore
  return site.end();
}
// What a column shows, and whether all of it is in sight.
const column = (table, title) => `(() => {
  const grid = document.querySelector('#view [data-grid="${table}"]').closest('.grid');
  const at = [...grid.querySelectorAll('.head button')].findIndex((b) => b.innerText.trim() === '${title}');
  return [...grid.querySelectorAll('.row')].map((r) => [r.children[at].innerText, r.children[at].scrollWidth <= r.children[at].clientWidth]);
})()`;
for (const width of [1440, 1000]) {
  test(`network errors can be read whole at ${width} px`, { skip, timeout: 60_000 }, async (t) => {
    const c1 = await opened(t, `${width},900`, 'Network', longNames());
    await c1.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
    const states = await until('the errors', () => c1(column('network', 'State')), (all) => all.length === 9); // prettier-ignore
    const whole = Object.values(ERRORS).map((name) => [name, true]);
    assert.deepEqual(states.filter(([name]) => name).toSorted(), whole.toSorted());
    const codes = await c1(column('network', 'Code'));
    assert.deepEqual(codes.slice(-3).map(([code]) => code), ['—', '—', '200']); // prettier-ignore
    assert.ok(codes.every(([, isWhole]) => isWhole), JSON.stringify(codes)); // prettier-ignore
  });

  test(`a long host in Network keeps its end at ${width} px`, { skip, timeout: 60_000 }, async (t) => {
    const long = 'one.of.many.servers.shop-cdn.example';
    const c1 = await opened(t, `${width},900`, 'Network', longNames([long]));
    await c1.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
    // Hosts have a column of their own only when the lists beside the view make room.
    if (width < 1100) for (const id of ['naved', 'fold']) await c1(`document.getElementById('${id}').click()`);
    // The name of each host, its tooltip, and the letters of it in sight
    const seen = `(() => {
      const at = [...document.querySelectorAll('#view .head button')].findIndex((b) => b.innerText.trim() === 'Host');
      return at < 0 ? [] : [...document.querySelectorAll('#view .row')].map((row) => {
        const cell = row.children[at];
        const text = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT).nextNode();
        const [box, range] = [cell.getBoundingClientRect(), document.createRange()];
        const isSeen = (_, n) => {
          range.setStart(text, n);
          range.setEnd(text, n + 1);
          const { left, right } = range.getBoundingClientRect();
          return left >= box.left - 0.5 && right <= box.right + 0.5;
        };
        return [text.data, cell.title, [...text.data].filter(isSeen).join('')];
      });
    })()`;
    const hosts = await until('the hosts', () => c1(seen), (all) => all.length === 10); // prettier-ignore
    for (const [name, title, letters] of hosts) {
      assert.equal(title, name);
      assert.ok(name.endsWith(letters) && letters.length >= 18, `${name}: ${letters}`);
    }
    assert.equal(hosts.find(([name]) => name === HOSTS[0])[2], HOSTS[0], 'one that fits is whole');
    assert.notEqual(hosts.find(([name]) => name === long)[2], long);
  });

  test(`hosts can be read whole at ${width} px`, { skip, timeout: 60_000 }, async (t) => {
    const c1 = await opened(t, `${width},900`, 'Overview', longNames());
    await c1.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
    await c1(`document.querySelector('#view [data-grid="hosts"]').scrollIntoView()`);
    const hosts = await until('the hosts', () => c1(column('hosts', 'Host')), (all) => all.length === HOSTS.length); // prettier-ignore
    assert.deepEqual(hosts.map(([name]) => name.split('  ')[0]).toSorted(), HOSTS.toSorted()); // prettier-ignore
    assert.ok(hosts.every(([, isWhole]) => isWhole), JSON.stringify(hosts)); // prettier-ignore
  });
}

test('an image that cannot be drawn keeps no place in its row', { skip, timeout: 60_000 }, async (t) => {
  const site = new Site(`${FROM}/`);
  const DOT = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const answers = {
    dot: Buffer.from(DOT, 'base64'),
    broken: `RIFF\x24\x23\0\0WEBPVP8X\x0a${'\0'.repeat(7)}\x7f\x02\0\x7f\x01\0${'x'.repeat(900)}`,
  };
  for (const [name, answer] of Object.entries(answers)) site.request(null, `${FROM}/${name}.img`, { answer, got: `content-type: image/${name === 'dot' ? 'png' : 'webp'}\n` }); // prettier-ignore
  for (let n = 0; n < 5; n++) site.request(null, `${FROM}/plain${n}`, { answer: 'text', got: 'content-type: text/plain\n' }); // prettier-ignore
  const c1 = await opened(t, '1440,900', 'Network', site.end());
  // Where each path begins, from the left of its cell
  const begins = `Object.fromEntries([...document.querySelectorAll('#view .with-small')].map((cell) => {
    const range = document.createRange();
    range.selectNodeContents([...cell.childNodes].find((n) => n.nodeType === Node.TEXT_NODE));
    return [cell.textContent, Math.round(range.getBoundingClientRect().left - cell.getBoundingClientRect().left)];
  }))`;
  await until('the picture', () => c1(`document.querySelectorAll('#view .small canvas').length`), (n) => n === 1); // prettier-ignore
  const at = await until('the broken one', () => c1(begins), (all) => all['/broken.img'] === all['/plain0']); // prettier-ignore
  assert.ok(at['/dot.img'] > at['/plain0'], 'beside its picture');
});

test('a bar of the activity has a round length', { skip, timeout: 60_000 }, async (t) => {
  const site = new Site(`${FROM}/`);
  for (let n = 0; n < 8; n++) site.wait(97).request(null, `${FROM}/${n}`);
  const c1 = await opened(t, '1440,900', 'Network', site.end());
  await c1(`[...document.querySelectorAll('#tabs button')].find((b) => b.textContent === 'Overview').click()`);
  await until('the chart', () => c1(`document.getElementById('lanes')?.clientWidth`), (width) => width > 0); // prettier-ignore
  // What it writes when it draws itself again
  const words = await c1(`(() => {
    const words = [];
    const draw = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (...all) { words.push(all[0]); draw.apply(this, all); };
    document.getElementById('lanes').onpointerleave();
    CanvasRenderingContext2D.prototype.fillText = draw;
    return words;
  })()`);
  assert.deepEqual(words.filter((s) => s.startsWith('peak')), ['peak 1 request per 5 ms']); // prettier-ignore
});
