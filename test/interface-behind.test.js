// The Overview says what a site runs on, and a row leads to the request that says it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { serveInterface } from '../scripts/interface.js';
import { skip, start, until } from './c1-page.js';
import { Site } from './shop.js';
import { folderOf } from './vm-loop.js';

const HOME = 'https://shop.example/';

test('what a site runs on stands in the Overview with its reason', { skip, timeout: 60000 }, async (t) => {
  const site = new Site();
  site.request(null, HOME, { answer: '<title>x</title>', got: 'content-type: text/html\nserver: cloudflare\nset-cookie: __cf_bm=1; Path=/\n' }); // prettier-ignore
  const at = site.script(`${HOME}a.js`, 'function a(){ fetch("/v1/users/17") }');
  site.request(at(1), `${HOME}v1/users/17`, { answer: '{}', got: 'content-type: application/json\nx-powered-by: <b>Express</b>\n' }); // prettier-ignore
  const file = `${folderOf(t)}/a.c1rec`;
  fs.writeFileSync(file, site.end());
  const server = await serveInterface(file);
  t.after(server.close);
  const browser = await start(t, { args: ['--window-size=1400,900'] });
  const c1 = await browser.open(`${server.url}#Overview`);
  const rows = (name) => c1(`[...document.querySelectorAll('[data-grid="${name}"] .row')].map((r) => r.innerText.replace(/\\s+/g, ' ').trim())`); // prettier-ignore

  assert.deepEqual(await until('the rows', () => rows('behind'), (r) => r.length === 3), [
    'Protection Cloudflare Bot Management shop.example cookie __cf_bm 1',
    'Delivery Cloudflare shop.example server: cloudflare 1',
    'Framework <b>Express</b> shop.example x-powered-by: <b>Express</b> 1',
  ]); // prettier-ignore
  assert.deepEqual(await rows('routes'), ['GET /v1/users/* shop.example 200 1']);
  await c1(`document.querySelectorAll('[data-grid="behind"] .row')[2].click()`);
  await until('the request', () => c1(`document.querySelector('#detail .address')?.innerText`), (s) => /users\/17/.test(s)); // prettier-ignore
});
