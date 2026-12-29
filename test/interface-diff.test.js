// The Diff view of the C1 page: two visits of one recording, and a second recording from a file.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { serveInterface } from '../scripts/interface.js';
import { skip, start, until } from './c1-page.js';
import { HOME, Site } from './shop.js';

function twice() {
  const site = new Site();
  const at = site.script('https://cdn.example/a.js', 'function look(){return screen.width}');
  site.read(at(1), 'Screen', 'get width', 1920);
  site.wait(500);
  site.add('RealmBegin', { url: HOME, frame: 'FRAME1', top: 'FRAME1' });
  site.read(at(1), 'Screen', 'get width', 1280);
  site.read(at(1), 'Navigator', 'get webdriver', true);
  return site.end();
}

test('two visits stand beside each other, and a row opens both sides', { skip, timeout: 60000 }, async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-diff-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  fs.writeFileSync(path.join(folder, 'twice.c1rec'), twice());
  const server = await serveInterface(path.join(folder, 'twice.c1rec'));
  t.after(server.close);
  const c1 = await (await start(t)).open(`${server.url}#Diff`);
  const rows = `[...document.querySelectorAll('#view .row[data-is]')].map((r) => r.dataset.is + ' ' + r.innerText)`;
  const found = await until('the rows', () => c1(rows), (list) => list.length === 2); // prettier-ignore
  assert.match(found[0], /^changed [^]*Screen\.width[^]*1920[^]*1280/);
  assert.match(found[1], /^added [^]*Navigator\.webdriver/);
  await c1(`document.querySelector('#view .row[data-is=changed]').click()`);
  const sides = `[...document.querySelectorAll('.sides .differs')].map((r) => r.innerText)`;
  await until('both sides', () => c1(sides), (list) => list.some((s) => /result[^]*1920[^]*1280/.test(s))); // prettier-ignore
  // The first letter that is another one: 1920 and 1280.
  const letters = `[...document.querySelectorAll('.sides .differs mark')].map((m) => m.textContent).join()`;
  assert.match(await c1(letters), /(^|,)9,2(,|$)/);
  // The same file as a second recording: its last visit is compared with the last one here.
  const kept = `[...document.querySelectorAll('[data-side=b] option')].find((o) => o.value.startsWith('kept'))`;
  await until('the kept one', () => c1(`${kept}?.value`), Boolean);
  await c1(`(() => {
    const choice = document.querySelector('[data-side=b]');
    choice.value = ${kept}.value;
    choice.dispatchEvent(new Event('change'));
  })()`);
  await until('no difference', () => c1(`document.getElementById('view').innerText`), (s) => /No difference/.test(s)); // prettier-ignore
});
