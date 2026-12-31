// Copies what the browser needs to run out of a build folder, so there is always a working copy to compare with.
// With --update it refreshes a copy it made before, such as C:\src\c1\browser, the last build that passed the tests.
// node scripts/baseline.js <runtime_deps.txt> <folder> [--update] [--from=out/Daily]
// The list is made with: gn desc out/Component //chrome:chrome runtime_deps. Each build folder has a list of its own.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { copyCore, copyInterface } from './interface.js';

const {
  values: options,
  positionals: [list, to],
} = parseArgs({
  allowPositionals: true,
  options: { update: { type: 'boolean' }, from: { type: 'string', default: 'out/Component' } },
});
const MARK = 'c1-copy.txt',
  from = path.join(process.env.C1_SRC ?? 'C:\\src\\c1', 'src', options.from);
if (!to) throw new Error('usage: baseline.js <runtime_deps.txt> <folder> [--update] [--from=out/Daily]');
if (fs.existsSync(to) && !(options.update && fs.existsSync(path.join(to, MARK))))
  throw new Error(`${to} already exists; a baseline is never overwritten`);

const names = fs
  .readFileSync(list, 'utf8')
  .split(/\r?\n/)
  .filter((n) => n && !n.startsWith('../') && !n.endsWith('.pdb'));
// Chrome's list leaves out Brave's own resource packs, and without them the copy starts and then exits.
const own = fs.readdirSync(from).filter((n) => /\.(pak|dll|bin|dat)$/.test(n));
const absent = [],
  changed = [];
for (const name of new Set([...names, ...own, 'brave.exe', 'args.gn', 'args_generated.gni'])) {
  const src = path.join(from, name);
  if (!fs.existsSync(src)) {
    absent.push(name);
    continue;
  }
  const s = fs.statSync(src),
    old = fs.statSync(path.join(to, name), { throwIfNoEntry: false });
  if (old && s.isFile() && old.size === s.size && Math.abs(old.mtimeMs - s.mtimeMs) < 2) continue;
  changed.push({ name, src, size: s.size, replaces: !!old && s.isFile() });
}
// Windows locks the files of a running browser. Finding that out halfway would leave a mix of two builds.
for (const { name, replaces } of changed)
  if (replaces)
    try {
      fs.closeSync(fs.openSync(path.join(to, name), 'r+'));
    } catch (e) {
      throw new Error(`Nothing was copied: ${name} is in use. Close the browser in ${to} first. (${e.code})`, {
        cause: e,
      });
    }
for (const { name, src } of changed) fs.cpSync(src, path.join(to, name), { recursive: true, preserveTimestamps: true });
if (!/baseline/i.test(to)) {
  copyInterface(to);
  console.log(copyCore(to));
}
const files = changed.length,
  bytes = changed.reduce((n, c) => n + c.size, 0);
if (options.update || !/baseline/i.test(to))
  fs.writeFileSync(path.join(to, MARK), 'Made by scripts/baseline.js; may be refreshed by it.\n');
console.log(`${files} entries, ${(bytes / 1e9).toFixed(2)} GB (folders not counted) -> ${to}`);
if (absent.length) console.log(`listed but not in the build: ${absent.join(', ')}`);
