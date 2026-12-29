// A disk that is full takes the beginning of a body and then fails. That half lies under the digest of the whole, and
// must not be given as the body once there is room again.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { Store } from '../src/store.js';

function halfWritten(t) {
  const store = Store.temporary();
  t.after(() => store.remove());
  const body = Buffer.from('{"ok":true,"token":"none"}');
  const { writeFileSync } = fs;
  const full = t.mock.method(fs, 'writeFileSync', (file, bytes) => {
    writeFileSync(file, bytes.subarray(0, 10));
    throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
  });
  assert.throws(() => store.put(body), /ENOSPC/);
  full.mock.restore();
  return { store, body };
}

test('half a body is written again', (t) => {
  const { store, body } = halfWritten(t);
  assert.equal(store.get(store.put(body)).toString(), body.toString());
});

test('a full disk leaves no part of a body behind', (t) => {
  const { store } = halfWritten(t);
  const left = fs.readdirSync(path.join(store.dir, 'blobs'), { recursive: true, withFileTypes: true });
  assert.deepEqual(left.filter((f) => f.isFile()).map((f) => f.name), []); // prettier-ignore
});

test('a half that an earlier version left is replaced', (t) => {
  const store = Store.temporary();
  t.after(() => store.remove());
  const text = 'größer als zehn Zeichen';
  const hash = store.put(text);
  const file = path.join(store.dir, 'blobs', hash.slice(0, 2), hash);
  fs.writeFileSync(file, Buffer.from(text).subarray(0, 10));
  assert.equal(store.put(Buffer.from(text)), hash);
  assert.equal(store.get(hash).toString(), text);
  const { mtimeMs } = fs.statSync(file);
  store.put(text);
  assert.equal(fs.statSync(file).mtimeMs, mtimeMs, 'a whole one is not written again');
});
