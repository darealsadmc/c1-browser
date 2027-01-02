// The settings of the recorder in the view of recordings, with real clicks, and what the last line says of a session.
// scripts/interface.js takes what the engine takes from build 53 on.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { SETTINGS } from '../scripts/interface.js';
import { serve, skip, start, until } from './c1-page.js';
import { hands, openRecording, the } from './hands.js';
import { shop } from './shop.js';

const REQUEST = `import('./platform.js').then(({ request }) => request('state'))`;
const pick = (label, title) => the(`[aria-label="${label}"] [role=radio]`, new RegExp(`^${title}$`));
const field = (name) => the(`input[name=${name}]`);
const text = (c1, selector) => () => c1(`document.querySelector('${selector}')?.innerText ?? ''`);
const has = (settings) => (now) => assert.deepEqual(now, { ...SETTINGS, ...settings });

// What the browser holds, asked for after the page has drawn it.
function settingsOf(c1) {
  const now = () => c1(`${REQUEST}.then(({ settings }) => settings)`);
  return (name, value) => until(`${name} = ${value}`, now, (s) => JSON.stringify(s[name]) === JSON.stringify(value));
}

test('each setting is changed by itself, and says when it holds', { skip, timeout: 120000 }, async (t) => {
  const { c1, click, write, key, again } = await openRecording(t, shop(), 'Recordings', { state: { settings: SETTINGS } });
  const becomes = settingsOf(c1);
  const view = text(c1, '#view');
  await until('the settings', view, (s) => /Private windows/.test(s));
  assert.doesNotMatch(await view(), /next start/);

  await click(pick('Private windows', 'On'));
  has({ private: true, restart: true })(await becomes('private', true));
  await until('the note', view, (s) => /changed: holds from the next start/.test(s));
  await click(pick('Keep each session', 'On'));
  await becomes('keep', true);
  await write(field('session_mb'), '2048');
  await key('Enter');
  await becomes('session_mb', 2048);
  await write(field('kept_mb'), '128');
  await key('Tab');
  has({ private: true, keep: true, session_mb: 2048, kept_mb: 128, restart: true })(await becomes('kept_mb', 128));

  // Back to what the browser goes by, nothing has to wait any more. Another page shows the same.
  await click(pick('Private windows', 'Off'));
  await click(pick('Keep each session', 'Off'));
  await write(field('session_mb'), '1024');
  await key('Tab');
  await becomes('session_mb', 1024);
  const other = await again();
  await until('the other page', () => other.c1(`${field('kept_mb')}?.value`), (v) => v === '128');
  await other.write(field('kept_mb'), '10240');
  await other.key('Enter');
  has({})(await becomes('kept_mb', 10240));
  await until('no note in either page', view, (s) => !/next start/.test(s));
}); // prettier-ignore

test('a size that the browser does not take changes nothing and says so', { skip, timeout: 60000 }, async (t) => {
  const { c1, click, write, key } = await openRecording(t, shop(), 'Recordings', { state: { settings: SETTINGS } });
  const becomes = settingsOf(c1);
  const alert = text(c1, '#view [role=alert]');
  for (const wrong of ['127', '1048577', '500.5', '']) {
    await write(field('session_mb'), wrong);
    await key('Tab');
    await until(`no to "${wrong}"`, alert, (s) => /Rejected.*128 to 1,048,576 MB/.test(s));
    await until('the old size', () => c1(`${field('session_mb')}.value`), (v) => v === '1024');
    has({})(await becomes('session_mb', 1024));
    await click(pick('Keep each session', 'On'));
    await becomes('keep', true);
    await until('no word of it any more', alert, (s) => s === '');
    await click(pick('Keep each session', 'Off'));
    await becomes('keep', false);
  }
}); // prettier-ignore

test('every call of listed sites or of all', { skip, timeout: 60000 }, async (t) => {
  const { c1, click, write, key } = await openRecording(t, shop(), 'Recordings', { state: { settings: SETTINGS } });
  const becomes = settingsOf(c1);
  const form = the('[data-list=every_call] input');
  await write(form, 'https://Bank.example/login?a=1');
  await key('Enter');
  await becomes('every_call', ['bank.example']);
  await write(form, 'localhost:8080');
  await click(the('[data-list=every_call] button'));
  await becomes('every_call', ['bank.example', 'localhost:8080']);
  await write(form, 'no site');
  await key('Enter');
  await click(the('#view button', 'Add shop.example'));
  await becomes('every_call', ['bank.example', 'localhost:8080', 'shop.example']);
  await click(the('[data-key="bank.example"] button'));
  await becomes('every_call', ['localhost:8080', 'shop.example']);
  await click(pick('Every call', 'All sites'));
  await becomes('every_call', true);
  await until('no list', () => c1(`!!${form}`), (is) => !is);
  await click(pick('Every call', 'Sites'));
  has({})(await becomes('every_call', []));
}); // prettier-ignore

test('only a browser that knows the settings shows them, for its own session', { skip, timeout: 60000 }, async (t) => {
  const old = await openRecording(t, shop(), 'Recordings');
  const none = await until('the kept ones', text(old.c1, '#view'), (s) => /shop\.example/.test(s));
  assert.doesNotMatch(none, /Private windows/);
  const { c1, click } = await openRecording(t, shop(), 'Recordings', { state: { settings: SETTINGS } });
  await click(the('[data-grid=kept] .row'));
  await until('the kept one', text(c1, '#back'), (s) => /back to live/.test(s));
  await click(the('#tabs button', 'Recordings'));
  assert.doesNotMatch(await until('the list', text(c1, '#view'), (s) => /shop\.example/.test(s)), /Private windows/);
}); // prettier-ignore

test('the last line says how long a session is kept and that its beginning is gone', { skip, timeout: 120000 }, async (t) => {
  const parts = (...numbers) => numbers.map((number) => ({ number }));
  const cases = [
    [{ temporary: true, parts: parts(1) }, /KB(?: {2}\d gaps?)? {2}temporary$/, 'Keep recording'],
    [{ temporary: true, parts: parts(1, 2) }, /KB(?: {2}\d gaps?)? {2}temporary$/, 'Keep recording'],
    [{ temporary: true, parts: parts(3, 4) }, /KB(?: {2}\d gaps?)? {2}beginning removed {2}temporary$/, 'Keep recording'],
    [{ temporary: false, parts: parts(2) }, /KB(?: {2}\d gaps?)? {2}beginning removed {2}kept$/, ''],
    [{ temporary: false, automatic: true, parts: parts(1) }, /KB(?: {2}\d gaps?)? {2}kept with each session$/, 'Keep recording'],
  ];
  for (const [state, says, keep] of cases) {
    const { c1, click } = await openRecording(t, shop(), 'Overview', { state });
    const line = () => c1(`document.getElementById('state').textContent`);
    await until(`${says}`, line, (s) => says.test(s));
    assert.equal(await c1(`document.getElementById('keep').checkVisibility() ? 'Keep recording' : ''`), keep);
    if (state.parts[0].number === 3) assert.match(await c1(`document.getElementById('state').title`), /^The first 2 files went/);
    if (!keep) continue;
    await click(the('#keep'));
    await until('kept', line, (s) => / {2}kept$/.test(s));
    assert.equal(await c1(`document.getElementById('keep').checkVisibility()`), false);
  }
}); // prettier-ignore

test('the settings hold in the browser after a restart', { skip, timeout: 120000 }, async (t) => {
  const home = await serve(t, { '/': ['text/html', '<!doctype html><title>t</title><link rel=icon href="data:,">'] });
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-interface-')); // `start` clears it when the browsers are gone.
  const first = await start(t, { profile });
  const c1 = await first.open('chrome://c1/#Recordings');
  const { click, write, key } = hands(c1);
  const becomes = settingsOf(c1);
  await until('the settings', text(c1, '#view'), (s) => /Private windows/.test(s));
  await click(pick('Keep each session', 'On'));
  await becomes('keep', true);
  await write(field('session_mb'), '512');
  await key('Enter');
  assert.equal((await becomes('session_mb', 512)).restart, true);
  await first.close();

  const second = await start(t, { profile, url: `${home}/` });
  const after = await second.open('chrome://c1/#Recordings');
  has({ keep: true, session_mb: 512 })(await settingsOf(after)('session_mb', 512));
  await until('the last line', text(after, '#state'), (s) => /kept with each session$/.test(s));
}); // prettier-ignore
