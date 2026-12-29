// The frame of the C1 page: the list of views at the side, and the parts of a request.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { serveInterface } from '../scripts/interface.js';
import { skip, start, until } from './c1-page.js';
import { pageModule } from './page-files.js';
import { Site } from './shop.js';

const TO = 'https://shop.example';
function recording() {
  const site = new Site();
  const at = site.script(`${TO}/a.js`, 'function send(){ fetch("/in") }');
  const headers = 'cookie: sid=1; theme=dark\naccept: */*\n';
  const got = 'content-type: application/json\nset-cookie: id=a=b; Path=/; HttpOnly\n';
  site.request(at(1), `${TO}/in?x=5`, { method: 'POST', body: '{"up":1}', answer: '{"down":2}', headers, got });
  site.request(at(1), `${TO}/other`, { answer: 'second answer' });
  return site.end();
}

test('cookies are read from both directions', async () => {
  const { cookiesSent } = await pageModule('cookie-lines.js');
  const { cookiesSet } = await pageModule('request-parts.js');
  assert.deepEqual(cookiesSent([['Cookie', 'a=1; b=x=y; bare']]), [['a', '1'], ['b', 'x=y'], ['', 'bare']]); // prettier-ignore
  assert.deepEqual(cookiesSet([['set-cookie', 'id=a=b; Path=/; HttpOnly']]), [{ name: 'id', value: 'a=b', more: 'Path=/; HttpOnly' }]); // prettier-ignore
  assert.deepEqual([cookiesSent(), cookiesSet()], [[], []]);
});

test(
  'the list folds and stays so, and each half of a request shows one part at a time',
  { skip, timeout: 60000 },
  async (t) => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-rail-'));
    t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
    const file = path.join(folder, 'a.c1rec');
    fs.writeFileSync(file, recording());
    const server = await serveInterface(file);
    t.after(server.close);
    const browser = await start(t, { args: ['--window-size=1400,900'] });
    const c1 = await browser.open(`${server.url}#Network`);
    const rows = `document.querySelectorAll('#view .row')`;
    await until('the requests', () => c1(`${rows}.length`), (n) => n === 2); // prettier-ignore
    assert.equal(await c1(`document.querySelector('#tabs [aria-current]').innerText`), 'Network');
    const width = `document.getElementById('tabs').offsetWidth`;
    assert.ok((await c1(width)) > 150);
    await c1(`document.getElementById('fold').click()`);
    assert.equal(await c1(width), 40);

    const detail = `document.getElementById('detail').innerText`;
    const choose = (half, title) =>
      c1(
        `[...document.querySelectorAll('[role=tablist][aria-label=${half}] button')].find((b) => b.textContent.startsWith('${title}')).click()`,
      );
    await c1(`${rows}[0].click()`);
    await until('both bodies', () => c1(detail), (s) => /"up": 1/.test(s) && /"down": 2/.test(s)); // prettier-ignore
    await choose('Request', 'Cookies');
    const cookies = await c1(detail);
    assert.match(cookies, /theme\s+dark/);
    assert.doesNotMatch(cookies, /"up": 1/, 'one part of a half is in sight');
    assert.match(cookies, /"down": 2/, 'the other half stays');
    await choose('Response', 'Cookies');
    assert.match(await c1(detail), /id\s+a=b; Path=\/; HttpOnly/);
    await choose('Request', 'Query');
    assert.match(await c1(detail), /x\s+5/);
    await choose('Response', 'Body');
    await c1(`${rows}[1].click()`);
    await until('the same part of the next one', () => c1(detail), (s) => /second answer/.test(s)); // prettier-ignore

    // Nobody recorded CPU time here, and 0 ms would be a lie.
    await c1(`[...document.querySelectorAll('#tabs button')].find((b) => b.textContent === 'Overview').click()`);
    const overview = await until('the overview', () => c1(`document.getElementById('view').innerText`), (s) => /Scripts by API calls/.test(s)); // prettier-ignore
    assert.match(overview, /cpu not sampled/);
    assert.doesNotMatch(await c1(`document.getElementById('lanes').getAttribute('aria-label')`), /CPU/);

    await c1('location.reload()').catch(() => {});
    await until('the list as it was left', () => c1(width).catch(() => 0), (n) => n === 40); // prettier-ignore
  },
);
