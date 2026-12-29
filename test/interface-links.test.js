// Every module of the page finds the names it imports. A missing one leaves the page empty, and nothing else in node
// notices.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { copyInterface } from '../scripts/interface.js';

const LINK = `
const [vm, fs, path] = [require('node:vm'), require('node:fs'), require('node:path')];
const all = new Map();
const get = (file) => {
  const name = path.basename(file);
  const text = () => fs.readFileSync(path.join(process.argv[1], name), 'utf8');
  if (!all.has(name)) all.set(name, new vm.SourceTextModule(text(), { identifier: name }));
  return all.get(name);
};
(async () => {
  for (const name of process.argv.slice(2)) await get(name).link(get);
  console.log(all.size);
})().catch((e) => console.log(e.message));`;

test('the page and its worker link', async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-links-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  copyInterface(folder);
  const args = ['--experimental-vm-modules', '--no-warnings', '-e', LINK, path.join(folder, 'c1-interface')];
  const { stdout } = await promisify(execFile)(process.execPath, [...args, 'app.js', 'worker.js']);
  assert.match(stdout, /^\d{3}\n$/, stdout);
});
