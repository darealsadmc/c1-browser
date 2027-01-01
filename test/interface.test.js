// chrome://c1, the page inside the browser: it works without any switch, and what it shows is what the site did.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { RecordingReader } from '../src/recording.js';
import { serve, skip, start, until } from './c1-page.js';

const SITE = {
  '/': [
    'text/html',
    '<!doctype html><title>t</title><link rel=icon href="data:,"><img src=x onerror="document.title=1"><script src="/a.js"></script>',
  ],
  '/a.js': [
    'text/javascript',
    `
function look(){return navigator.hardwareConcurrency+screen.width}
function tell(){fetch('/collect?who=<img src=x onerror=alert(1)>',{method:'POST',body:'seen '+look()})}
tell(); document.cookie='mine=1';`,
  ],
  '/collect': ['text/plain', '<b>stored</b>'],
};

test('the page shows what a site does, without any setting', { skip, timeout: 60000 }, async (t) => {
  const home = await serve(t, SITE);
  const browser = await start(t);
  await browser.open(`${home}/`);
  const c1 = await browser.open('chrome://c1/#Network');
  const text = await until(
    'the request',
    () => c1("document.getElementById('view').innerText"),
    (s) => s?.includes('collect'),
  );
  assert.match(text, /POST/);

  await c1("[...document.querySelectorAll('.row[data-id]')].find(r => r.innerText.includes('collect')).click()");
  // Each part of the request, one after another.
  const parts = `[...document.querySelectorAll('.tabs button, .own button')].map(b => (b.click(), document.getElementById('detail').innerText)).join('\\n')`;
  const detail = await until(
    'the detail',
    () => c1(parts),
    (s) => s?.includes('<b>stored</b>') && /the script ran/.test(s),
  );
  assert.match(detail, /seen \d+/, 'the body it sent');
  assert.match(detail, /<img src=x onerror=alert\(1\)>/, 'a hostile address is text');
  assert.equal(await c1("document.querySelectorAll('#detail img, #detail b').length"), 0);
  assert.match(detail, /the script ran for the first time/);
  assert.match(detail, /caller\s+tell a\.js:\d+:\d+/);
  await c1("document.querySelector('.copies').click()");
  assert.ok(await c1('!!document.querySelector(\'#menu [title="Copy as cURL (bash)"]\')'));

  await c1("[...document.querySelectorAll('#tabs button')].find(b => b.textContent === 'API').click()");
  assert.match(await c1("document.getElementById('view').innerText"), /hardwareConcurrency/);
  const outside =
    "import('./platform.js').then(p => p.request('..%2f..%2fbrave.exe', 'text')).then(() => 'served', () => 'refused')";
  assert.equal(await c1(outside), 'refused', 'only its own files are served');

  const folder = path.join(browser.profile, 'C1 session');
  const reader = new RecordingReader();
  const urls = reader
    .feed(fs.readFileSync(path.join(folder, fs.readdirSync(folder)[0])))
    .filter((r) => r.kind === 'RealmBegin')
    .map((r) => r.fields.url);
  assert.ok(urls.includes(`${home}/`));
  assert.ok(!urls.some((u) => u?.startsWith('chrome://c1')), 'C1 does not watch itself');

  await browser.close();
  assert.deepEqual(fs.readdirSync(folder), [], 'nothing stays behind');
  assert.ok(!fs.existsSync(path.join(browser.profile, 'C1 recordings')));
});

test('a recording somebody keeps is still there afterwards', { skip, timeout: 60000 }, async (t) => {
  const browser = await start(t);
  await browser.open(`${await serve(t, SITE)}/`);
  const c1 = await browser.open('chrome://c1/');
  await until(
    'the keep button',
    () => c1("!document.getElementById('keep').hidden"),
    (x) => x === true,
  );
  await c1("document.getElementById('keep').click()");
  await until(
    'the answer',
    () => c1("document.getElementById('state').textContent"),
    (s) => /kept/.test(s),
  );
  await browser.close();
  assert.deepEqual(fs.readdirSync(path.join(browser.profile, 'C1 session')), []);
  assert.equal(fs.readdirSync(path.join(browser.profile, 'C1 recordings')).length, 1);
});
