// With Follow on, the page opens what an agent asks about: the event, or the line of the script.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { serveInterface } from '../scripts/interface.js';
import { skip, start, until } from './c1-page.js';
import { Site } from './shop.js';
import { folderOf } from './vm-loop.js';

const HOME = 'https://shop.example/';
const BROWSER = { stream: 0, realm: 0 };

test('the page opens what the agent asks about', { skip, timeout: 60000 }, async (t) => {
  const site = new Site();
  const at = site.script(`${HOME}a.js`, 'function a(){ fetch("/event") }\nfunction b(){ return 2 }');
  site.request(at(1), `${HOME}event`, { answer: 'x' });
  const file = `${folderOf(t)}/a.c1rec`;
  const write = () => fs.writeFileSync(file, site.written);
  const asks = (tool, input) => {
    const note = JSON.stringify({ recording: 'live', ...input });
    site.add('AgentDid', { name: 'step', value: JSON.stringify({ tool, note }) }, BROWSER);
    write();
  };
  asks('why', { event: 1 });
  const server = await serveInterface(file);
  t.after(server.close);
  const browser = await start(t, { args: ['--window-size=1400,900'] });
  const c1 = await browser.open(`${server.url}#Agents`);
  await until('the levels', () => c1(`!!document.querySelector('[data-level=act]')`), Boolean);
  await c1(`document.querySelector('[data-level=act]').click()`);
  await until('the switch', () => c1(`!!document.querySelector('[data-agent=follow]')`), Boolean);
  const detail = () => c1(`document.getElementById('detail').hidden ? '' : document.getElementById('detail').innerText`); // prettier-ignore
  assert.equal(await detail(), '', 'nothing opens by itself');

  await c1(`document.querySelector('[data-agent=follow]').click()`);
  assert.match(await until('the event', detail, Boolean), /event/);
  asks('code', { script: 0, line: 2, column: 1 });
  const line = () => c1(`location.hash.startsWith('#Code') || document.querySelector('#tabs [aria-current]')?.textContent.startsWith('Code') ? document.querySelector('#view .lines')?.innerText ?? '' : ''`); // prettier-ignore
  assert.match(await until('the script', line, Boolean), /function b/);

  await c1(`document.querySelector('[data-agent=follow]').click()`);
  await c1(`document.querySelector('#tabs button').click()`);
  asks('why', { event: 1 });
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(await line(), '', 'off again, the view stays where it is');
});
