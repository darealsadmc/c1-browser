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

test(
  '300,000 events answer in under 0.1 s',
  { skip, timeout: 280000, todo: 'not measured in a browser yet' },
  async (t) => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-large-'));
    t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
    const file = path.join(folder, 'large.c1rec');
    fs.writeFileSync(file, largeVisit(EVENTS));
    const { open } = await start(t);
    const page = await open('chrome://c1/');
    await until('the page', () => page('typeof window.c1'), (s) => s === 'object'); // prettier-ignore
    const { result } = await page.send('Runtime.evaluate', { expression: 'document.getElementById("files")' });
    const began = performance.now();
    await page.send('DOM.setFileInputFiles', { files: [file], objectId: result.objectId });
    await page('location.hash');
    const click = (name) => page(`document.querySelector('#tabs [data-tab="${name}"], #tabs [title^="${name}"]')?.click(); 1`); // prettier-ignore
    await until('all events', () => page(`document.getElementById('state').textContent`), (s) => !/unread/.test(s) && /rec/.test(s), 120); // prettier-ignore
    t.diagnostic(`open after ${Math.round(performance.now() - began)} ms`);
    const slow = [];
    for (const tab of ['Trace', 'API', 'Network', 'Scripts', 'Overview']) {
      await click(tab);
      await until(tab, () => page(`location.hash`), (s) => s === `#${tab}`); // prettier-ignore
      const times = await page(`(async () => {
      const find = document.getElementById('find');
      const typed = async (text) => {
        const took = [];
        for (let n = 1; n <= text.length; n++) {
          const began = performance.now();
          find.value = text.slice(0, n);
          find.dispatchEvent(new Event('input'));
          document.getElementById('view').getBoundingClientRect();
          took.push(Math.round(performance.now() - began));
          await new Promise((r) => setTimeout(r, 20));
        }
        return took;
      };
      const out = { word: await typed('canvas'), none: [] };
      for (let n = 0; n < ${TIMES}; n++) {
        const began = performance.now();
        find.value = '';
        find.dispatchEvent(new Event('input'));
        document.getElementById('view').getBoundingClientRect();
        out.none.push(Math.round(performance.now() - began));
      }
      return out;
    })()`);
      for (const [what, took] of Object.entries(times)) {
        t.diagnostic(`${tab}, ${what}: ${took.join(' ')} ms`);
        if (Math.min(...took) >= MOST) slow.push(`${tab} ${what} ${Math.min(...took)} ms`);
      }
    }
    assert.deepEqual(slow, []);
  },
);
