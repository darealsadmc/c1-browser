// The Bytes tool: a chain that is typed or put together from what is offered, and a chain that is kept.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import zlib from 'node:zlib';
import { serveInterface } from '../scripts/interface.js';
import { skip, start, until } from './c1-page.js';
import { Site } from './shop.js';
import { folderOf } from './vm-loop.js';

test('a value is taken apart step by step, and the chain can be kept', { skip, timeout: 60000 }, async (t) => {
  const file = `${folderOf(t)}/a.c1rec`;
  fs.writeFileSync(file, new Site().end());
  const server = await serveInterface(file);
  t.after(server.close);
  const browser = await start(t, { args: ['--window-size=1400,900'] });
  const c1 = await browser.open(`${server.url}#Bytes`);
  const result = () => c1(`document.querySelector('.byte-result')?.textContent`);
  const type = (where, text) => `(() => { const f = document.querySelector('${where}'); f.value = ${JSON.stringify(text)}; f.dispatchEvent(new Event('input')); })()`; // prettier-ignore
  const press = (text) => `[...document.querySelectorAll('.bytes-tool button')].find((b) => b.textContent === '${text}').click()`; // prettier-ignore
  const offered = () => c1(`[...document.querySelectorAll('.next-steps button')].map((b) => b.textContent)`);

  await until('the tool', result, (r) => r === '');
  await c1(type('.bytes-tool textarea', zlib.gzipSync('{"a":"<b>x</b>"}').toString('base64')));
  await until('an offer', offered, (o) => o.includes('+ base64'));
  await c1(press('+ base64'));
  await until('the next offer', offered, (o) => o.join() === '+ gunzip');
  await c1(press('+ gunzip'));
  await until('the text', result, (r) => r === '{"a":"<b>x</b>"}');
  assert.equal(await c1(`document.querySelector('.chain-text').value`), 'base64 | gunzip');
  assert.equal(await c1(`document.querySelectorAll('.bytes-tool b').length`), 0);

  await c1(`document.querySelector('[aria-label="Name of the chain"]').value = 'mine'`);
  await c1(press('Keep'));
  await c1(type('.chain-text', 'base64 | xor zz'));
  const fault = await until('the fault', () => c1(`document.querySelector('.byte-steps .bad')?.textContent`), (s) => !!s); // prettier-ignore
  assert.match(fault, /bytes in hex/);
  await c1(`(() => { const s = document.querySelector('[aria-label="Kept chains"]'); s.value = 'mine'; s.dispatchEvent(new Event('change')); })()`); // prettier-ignore
  await until('the kept chain', result, (r) => r === '{"a":"<b>x</b>"}');
});
