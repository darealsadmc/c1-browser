// Everything on one clock: a line for each script, host, kind or thread. A click on a line opens the event at that
// place, and a drag over it picks the time.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { serveInterface } from '../scripts/interface.js';
import { skip, start, until } from './c1-page.js';
import { Site } from './shop.js';
import { folderOf } from './vm-loop.js';

const HOME = 'https://shop.example/';

test('events stand on one clock, open with a click and are cut with a drag', { skip, timeout: 60000 }, async (t) => {
  const site = new Site();
  site.request(null, HOME, { answer: '<title>x</title>', got: 'content-type: text/html\n' });
  const at = site.script(`${HOME}a.js`, 'function a(){ fetch("/event") }');
  for (const n of [1, 2, 3, 4]) site.request(at(1), `https://api.example/${n}`, { answer: 'x' });
  const file = `${folderOf(t)}/a.c1rec`;
  fs.writeFileSync(file, site.end());
  const server = await serveInterface(file);
  t.after(server.close);
  const browser = await start(t, { args: ['--window-size=1400,900'] });
  const c1 = await browser.open(`${server.url}#Timeline`);
  const rows = () => c1(`[...document.querySelectorAll('#view .row')].map((r) => [...r.children].map((c) => c.innerText.trim()))`); // prettier-ignore
  const chip = (name) => c1(`[...document.querySelectorAll('#view .chips button')].find((b) => b.textContent === '${name}').click()`); // prettier-ignore
  // The pointer goes down at `from` and up at `to`, parts of the width of the last line.
  const drag = (from, to = from) => c1(`(() => {
    const line = [...document.querySelectorAll('#view .track')].at(-1);
    const { left, width, top } = line.getBoundingClientRect();
    const send = (type, part) => line.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: left + part * width, clientY: top + 9 }));
    send('pointerdown', ${from}); send('pointerup', ${to}); send('click', ${to});
  })()`); // prettier-ignore

  const scripts = await until('the lines', rows, (r) => r.length === 2);
  assert.deepEqual(scripts.map((r) => r.slice(0, 2)), [['(no script)', '1'], [scripts[1][0], '4']]); // prettier-ignore
  assert.match(scripts[1][0], /a\.js/);
  await chip('Host');
  const hosts = await until('the hosts', rows, (r) => r.some(([name]) => name === 'api.example'));
  assert.deepEqual(hosts.map(([name, n]) => [name, n]), [['shop.example', '1'], ['api.example', '4']]); // prettier-ignore

  await drag(1);
  const opened = await until('the last event', () => c1(`document.getElementById('detail').hidden ? '' : document.getElementById('detail').innerText`), Boolean); // prettier-ignore
  assert.match(opened, /api\.example\/4|\b4\b/);
  await drag(0, 0.6);
  await until('fewer events', rows, (r) => r.length > 0 && r.reduce((n, [, events]) => n + Number(events), 0) < 5);
  assert.equal(await c1(`document.getElementById('span').value`), 'drag');
});
