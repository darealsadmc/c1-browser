// Several programs with one store: the server of a model, and commands somebody types meanwhile.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { Store } from '../src/store.js';

test('programs that open and write one new store at once wait for each other', { timeout: 60000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-store-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const code = `import { Store } from ${JSON.stringify(pathToFileURL(path.join(import.meta.dirname, '../src/store.js')).href)};
    while (Date.now() < Number(process.argv[2])); // All at the same moment
    const s = new Store(process.argv[1]);
    for (let i = 0; i < 100; i++) s.insert('notes', { target: 't', text: String(i) });
    s.close();`;
  const moment = String(Date.now() + 1500);
  const run = () => new Promise((done) => {
    const p = spawn(process.execPath, ['--input-type=module', '-e', code, dir, moment], { stdio: ['ignore', 'ignore', 'pipe'] });
    let said = '';
    p.stderr.on('data', (d) => { said += d; });
    p.on('exit', (status) => done({ status, said }));
  });
  for (const { status, said } of await Promise.all(Array.from({ length: 6 }, run))) assert.equal(status, 0, said);
  const store = new Store(dir);
  assert.equal(store.all('SELECT count(*) n FROM notes')[0].n, 600);
  store.close();
});

test('a column that another program adds at the same moment is no error', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-store-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  let other = null;
  // The other program is quicker: it writes between the first look at the table and what follows from it.
  class Slower extends Store {
    all(sql, ...args) {
      const found = super.all(sql, ...args);
      if (!other && sql.includes('table_info(names)')) {
        other = new DatabaseSync(path.join(dir, 'c1.sqlite'));
        other.exec('ALTER TABLE names ADD COLUMN uid TEXT');
        other.close();
      }
      return found;
    }
  }
  const store = new Slower(dir);
  assert.ok(other);
  assert.equal(store.all('PRAGMA table_info(names)').filter((c) => c.name === 'uid').length, 1);
  store.close();
});
