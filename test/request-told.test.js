// What a verb gives about a request are fields that C1 knows. One that it does not know is handed on as text of the
// page, so a new column of the store has to be given a meaning or left out.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Store } from '../src/store.js';
import { render } from '../src/untrusted.js';
import { harness } from '../src/verbs.js';

test('a request is told in fields that have a meaning', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-fields-'));
  const store = new Store(dir);
  try {
    const instance = store.insert('instances', { url: 'https://shop.example/', started: new Date().toISOString() });
    const row = { instance, url: 'https://shop.example/a', method: 'GET', type: 'Fetch', status: 200 };
    const id = store.insert('requests', { ...row, moments: '[1.5,20.25,31]' });
    const given = render(await harness(store).call('request', { id }), true);
    assert.equal(given.status, 200);
    assert.deepEqual(given.items ?? [], [], 'nothing without a meaning');
  } finally {
    store.close?.();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
