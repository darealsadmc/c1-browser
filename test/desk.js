// A store in a folder of its own, and recordings to ask questions about.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { importRecording } from '../src/import.js';
import { Store } from '../src/store.js';
import { harness } from '../src/verbs.js';

export function desk(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-test-'));
  const store = new Store(path.join(dir, 'data'));
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const file = (name, bytes) => {
    const to = path.join(dir, name);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, bytes);
    return to;
  };
  return { dir, store, file, save: (files) => importRecording(store, files), ...harness(store, options) };
}
