// Copies what the browser needs to run out of a build folder, so there is always a working copy to compare with.
// With --update it refreshes a copy it made before, such as C:\src\c1\browser, the last build that passed the tests.
// node scripts/baseline.js <runtime_deps.txt> <folder> [--update]     (list made with: gn desc out/Component //chrome:chrome runtime_deps)
import fs from 'node:fs';
import path from 'node:path';

const [list, to, flag] = process.argv.slice(2), MARK = 'c1-copy.txt';
const from = path.join(process.env.C1_SRC ?? 'C:\\src\\c1', 'src/out/Component');
if (!to) throw new Error('usage: baseline.js <runtime_deps.txt> <new folder>');
if (fs.existsSync(to) && !(flag === '--update' && fs.existsSync(path.join(to, MARK)))) throw new Error(`${to} already exists; a baseline is never overwritten`);

const names = fs.readFileSync(list, 'utf8').split(/\r?\n/).filter(n => n && !n.startsWith('../') && !n.endsWith('.pdb'));
// Chrome's list leaves out Brave's own resource packs, and without them the copy starts and then exits.
const own = fs.readdirSync(from).filter(n => /\.(pak|dll|bin|dat)$/.test(n));
let files = 0, bytes = 0, absent = [];
for (const name of new Set([...names, ...own, 'brave.exe', 'args.gn', 'args_generated.gni'])) {
  const src = path.join(from, name);
  if (!fs.existsSync(src)) { absent.push(name); continue; }
  const s = fs.statSync(src), old = fs.statSync(path.join(to, name), { throwIfNoEntry: false });
  if (old && s.isFile() && old.size === s.size && Math.abs(old.mtimeMs - s.mtimeMs) < 2) continue;
  fs.cpSync(src, path.join(to, name), { recursive: true, preserveTimestamps: true });
  files++; bytes += s.size;
}
if (flag === '--update' || !/baseline/i.test(to)) fs.writeFileSync(path.join(to, MARK), 'Made by scripts/baseline.js; may be refreshed by it.\n');
console.log(`${files} entries, ${(bytes / 1e9).toFixed(2)} GB (folders not counted) -> ${to}`);
if (absent.length) console.log(`listed but not in the build: ${absent.join(', ')}`);
