// The service answers events and overview as src/verbs.js does.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { importRecording } from '../src/import.js';
import { Store } from '../src/store.js';
import { compareAll } from './answer-pairs.js';
import { skip } from './built-service.js';
import { pages } from './made-up-pages.js';
import { shop } from './shop.js';

const DATA = path.join(import.meta.dirname, 'data');
const WITHOUT = [[], ['vault.example'], ['shop.example', 'mail.example.co.uk']];

function saveAs(store, name, bytes) {
  const file = path.join(store.dir, `${name}.c1rec`);
  fs.writeFileSync(file, bytes);
  return file;
}
test('a recording that is a file gets the same answers', { skip }, async (t) => {
  const store = Store.temporary();
  t.after(() => store.remove());
  const names = fs.readdirSync(DATA).filter((name) => name.endsWith('.c1rec'));
  const files = [...names.map((name) => path.join(DATA, name)), saveAs(store, 'shop', shop({ words: 'é🦀' }))];
  for (const hidden of WITHOUT) await compareAll(store, files, { hidden });
  const made = [1, 2, 3, 4].map((seed) => saveAs(store, `made-${seed}`, pages(seed)));
  let sum = 0;
  for (const [seed, hidden] of WITHOUT.entries()) sum += (await compareAll(store, made, { hidden }, { seed })).events;
  assert.ok(sum > 3000, String(sum));
});
test('a saved session gets the same answers', { skip }, async (t) => {
  const store = Store.temporary();
  t.after(() => store.remove());
  // A session without private windows is answered from its rows, any other from its recording.
  const names = fs.readdirSync(DATA).filter((name) => name.endsWith('.c1rec'));
  const files = [
    ...names.map((name) => path.join(DATA, name)),
    saveAs(store, 'shop', shop({ words: 'é🦀' })),
    ...[1, 2, 3].map((seed) => saveAs(store, `made-${seed}`, pages(seed))),
  ];
  const saved = files.map((file) => importRecording(store, file));
  let sum = 0;
  for (const [seed, hidden] of WITHOUT.entries())
    sum += (await compareAll(store, saved.map(String), { hidden }, { seed })).events;
  assert.ok(sum > 2000, String(sum));
});
