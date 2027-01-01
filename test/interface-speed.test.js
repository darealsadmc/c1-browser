// 300,000 events in the page: every letter in the filter, every click and every step has to come at once.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { skip, start, until } from './c1-page.js';
import { largeVisit } from './large-visit.js';

const EVENTS = 300_000;
const MOST = 100; // Milliseconds. The quickest of several, because other work runs on this computer
const TIMES = 5;
const VIEWS = ['Trace', 'API', 'Network', 'Scripts', 'Overview'];

/* global document, KeyboardEvent */
// These run in the page. Reading a size at the end makes it lay out what was drawn.
async function typeIn(times, field = '#find') {
  const find = document.querySelector(field);
  const timed = async (text) => {
    const began = performance.now();
    find.value = text;
    find.dispatchEvent(new Event('input'));
    document.getElementById('view').getBoundingClientRect();
    const took = Math.round(performance.now() - began);
    await new Promise((r) => setTimeout(r, 20));
    return took;
  };
  const out = { word: [], none: [] };
  for (let n = 1; n <= 'canvas'.length; n++) out.word.push(await timed('canvas'.slice(0, n)));
  for (let n = 0; n < times; n++) out.none.push(await timed(''));
  return out;
}
// A host in the list beside the view, which filters by it, and again, which shows everything.
async function pressHostIn(times) {
  const out = [];
  for (let n = 0; n < 2 * times; n++) {
    const began = performance.now();
    document.querySelector('#nav .row[data-type=host]').click();
    document.getElementById('view').getBoundingClientRect();
    out.push(Math.round(performance.now() - began));
    await new Promise((r) => setTimeout(r, 20));
  }
  return { only: out.filter((_, n) => n % 2 === 0), all: out.filter((_, n) => n % 2) };
}
async function chooseIn(times) {
  const shown = () => document.getElementById('detail').textContent; // Repeated calls share a row, so the row can stay
  const timed = async (act) => {
    const before = shown();
    const began = performance.now();
    act();
    document.getElementById('view').getBoundingClientRect();
    const took = Math.round(performance.now() - began);
    await new Promise((r) => setTimeout(r, 20));
    if (!shown() || shown() === before) throw new Error(`nothing else is shown than ${before.slice(0, 80)}`);
    return took;
  };
  const press = (key) => () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  document.activeElement?.blur();
  const out = { click: [], arrow: [], forward: [], back: [] };
  for (let n = 1; n <= times; n++)
    out.click.push(await timed(() => document.querySelectorAll('#view .row[data-id]')[n].click()));
  for (let n = 0; n < times; n++) out.arrow.push(await timed(press('ArrowDown')));
  for (let n = 0; n < times; n++) out.forward.push(await timed(press('.')));
  for (let n = 0; n < times; n++) out.back.push(await timed(press(',')));
  return out;
}

test('300,000 events answer in under 0.1 s', { skip, timeout: 280000 }, async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-large-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const file = path.join(folder, 'large.c1rec');
  fs.writeFileSync(file, largeVisit(EVENTS));
  const { open } = await start(t);
  const page = await open('chrome://c1/');
  // A view that breaks off is quick as well.
  await page(`globalThis.broken = []; addEventListener('error', (e) => { broken.push(e.message); })`);
  await until('the page', () => page('typeof window.c1'), (s) => s === 'object'); // prettier-ignore
  const { result } = await page.send('Runtime.evaluate', { expression: 'document.getElementById("files")' });
  const began = performance.now();
  await page.send('DOM.setFileInputFiles', { files: [file], objectId: result.objectId });
  await until('all events', () => page(`document.getElementById('state').textContent`), (s) => !/unread/.test(s) && /rec/.test(s), 120); // prettier-ignore
  t.diagnostic(`open after ${Math.round(performance.now() - began)} ms`);
  const slow = [];
  const look = (where, times) => {
    for (const [what, took] of Object.entries(times)) {
      t.diagnostic(`${where}, ${what}: ${took.join(' ')} ms`);
      if (Math.min(...took) >= MOST) slow.push(`${where} ${what} ${Math.min(...took)} ms`);
    }
  };
  const go = async (view) => {
    await page(`document.querySelector('#tabs [data-tab="${view}"], #tabs [title^="${view}"]')?.click(); 1`);
    await until(view, () => page('location.hash'), (s) => s === `#${view}`); // prettier-ignore
  };
  for (const view of VIEWS) {
    await go(view);
    await until(`rows in ${view}`, () => page(`document.querySelectorAll('#view .row').length`), (n) => n > 2); // prettier-ignore
    look(view, await page(`(${typeIn})(${TIMES})`));
  }
  await go('Network');
  // The list of sources is there from 900 pixels on.
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false }); // prettier-ignore
  await until('hosts', () => page(`document.querySelectorAll('#nav .row[data-type=host]').length`), Boolean);
  look('Sources', await page(`(${typeIn})(${TIMES}, '#nav input')`));
  look('Sources', await page(`(${pressHostIn})(${TIMES})`));
  await page.send('Emulation.clearDeviceMetricsOverride');
  await go('Trace');
  for (const word of ['', 'canvas']) {
    await page(`(() => {
      const find = document.getElementById('find');
      find.value = '${word}';
      find.dispatchEvent(new Event('input'));
    })()`);
    look(`Trace with "${word}"`, await page(`(${chooseIn})(${TIMES})`));
  }
  assert.deepEqual(await page('broken'), []);
  assert.deepEqual(slow, []);
});
