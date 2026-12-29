// Says what a newer version of Brave does to our changes, before anything in the source tree is touched.
//   node scripts/update.js look                       the version we have and the newest release
//   node scripts/update.js try <version> [folder]     carries every change of ours over, in a folder beside the tree
// docs/UPDATING.md has the whole routine. This script reads the tree, downloads single files, and writes only into its
// folder: `merged` with the files as they would be, `report.json` with all that is printed and more.
import fs from 'node:fs';
import path from 'node:path';
import { carried, Folder, gitVersion, namesIn, partsOfPatch } from './carry.js';
import { chromiumOf, partsOf, REPOS, Tree, Upstream } from './upstream.js';

const ROOT = path.join(import.meta.dirname, '..');
const ENGINE = path.join(ROOT, 'engine');
const SRC = path.join(process.env.C1_SRC ?? 'C:\\src\\c1', 'src');
const NEWEST = 'https://versions.brave.com/latest/release-windows-x64.version';
const IS_CODE = /\.(cc|h|mm)$/;

const braveOf = (tree) => `v${JSON.parse(tree.text('brave', 'package.json')).version}`;
const patchName = (repo, file) => `${REPOS[repo].braves}${file.replaceAll('/', '-')}.patch`;

/** What happens to each file of Brave's and Chromium's that we change. */
export async function patchesIn(tree, upstream, folder, patches) {
  const out = [];
  for (const [repo, patch] of Object.entries(patches)) {
    const { braves } = REPOS[repo];
    const files = [...partsOfPatch(patch)];
    const news = await Promise.all(
      files.map(([file]) =>
        Promise.all([upstream.text(repo, file), braves && upstream.text('brave', patchName(repo, file))]),
      ),
    );
    for (const [n, [file, part]] of files.entries()) {
      const old = { text: tree.text(repo, file), braves: braves && tree.text('brave', patchName(repo, file)) };
      const [text, theirs] = news[n];
      const result = carried(folder, file, part, old, { text, braves: theirs });
      out.push({ repo, file, ...result });
    }
  }
  return out;
}

/** `upstream` that reads what did not change from the tree. A small update of Brave often keeps its Chromium. */
export function besides(tree, upstream, from, to) {
  const isSame = (repo) => from[repo] === to[repo];
  return {
    text: async (repo, file) => (isSame(repo) ? tree.text(repo, file) : upstream.text(repo, file)),
    isSame,
  };
}

// Where an include of ours lies: { repo, file }. A header made from a .mojom file changes with that file.
function headerOf(include, isV8) {
  const file = include.replace(/\.mojom(-[a-z-]+)?\.h$/, '.mojom');
  if (isV8 && /^(src|include)\//.test(file)) return { repo: 'v8', file };
  if (file.startsWith('v8/')) return { repo: 'v8', file: file.slice(3) };
  if (file.startsWith('libplatform/')) return { repo: 'v8', file: `include/${file}` };
  if (file.startsWith('brave/')) return { repo: 'brave', file: file.slice(6) };
  return { repo: 'chromium', file };
}

/** The headers our own files stand on: 'repo file' -> { repo, file, users: names our files use }. */
export function headersOf(ours) {
  const headers = new Map();
  for (const { name, text } of ours) {
    const words = namesIn(text);
    for (const [, include] of text.matchAll(/^#include "([^"]+\/[^"]+)"/gm)) {
      if (include.startsWith('../')) continue; // Beside it, so it is ours
      const header = headerOf(include, /^v8(-src)?[\\/]/.test(name));
      const key = `${header.repo} ${header.file}`;
      const known = headers.get(key) ?? { ...header, users: [] };
      known.users.push({ name, words });
      headers.set(key, known);
    }
  }
  return [...headers.values()];
}

/** Which of those headers changed, and which names our files use are no longer in them. */
export async function changedHeaders(tree, upstream, folder, headers) {
  const out = [];
  for (const [repo, list] of Map.groupBy(headers, (h) => h.repo)) {
    if (upstream.isSame?.(repo)) continue;
    const old = tree.existing(repo, list.map((h) => h.file)); // prettier-ignore
    const there = list.filter((h) => old.has(h.file)); // The others are ours, or are made while building
    const texts = await Promise.all(there.map((h) => upstream.text(repo, h.file)));
    for (const [n, { file, users }] of there.entries()) {
      const [before, now] = [tree.text(repo, file), texts[n]];
      if (before === now) continue;
      const names = users.map((u) => u.name);
      if (now === undefined) {
        out.push({ repo, file, users: names, isGone: true, lost: [] });
        continue;
      }
      const [had, has] = [namesIn(before), namesIn(now)];
      const used = new Set(users.flatMap((u) => [...u.words]));
      const lost = [...had].filter((name) => used.has(name) && !has.has(name));
      out.push({ repo, file, users: names, ...folder.changed(before, now), lost });
    }
  }
  return { looked: headers.length, changed: out };
}

function ownFiles() {
  return fs
    .readdirSync(ENGINE, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && IS_CODE.test(e.name))
    .map((e) => path.join(e.parentPath, e.name))
    .map((file) => ({ name: path.relative(ENGINE, file), text: fs.readFileSync(file, 'utf8') }));
}

const print = (line = '') => process.stdout.write(`${line}\n`);
const count = (list, state) => list.filter((f) => f.state === state).length;

function told({ from, to, files, headers }) {
  print(`Brave ${from.brave} -> ${to.brave}, Chromium ${from.chromium} -> ${to.chromium}`);
  for (const repo of ['v8', 'perfetto']) if (from[repo] === to[repo]) print(`${repo} is the same version`);
  print();
  print(
    `${files.length} files we change: ${count(files, 'same')} not changed there, ` +
      `${count(files, 'merged')} merged, ${count(files, 'conflict')} with conflicts, ` +
      `${files.filter((f) => !['same', 'merged', 'conflict'].includes(f.state)).length} whose place is gone`,
  );
  for (const f of files.filter((x) => x.state !== 'same')) {
    if (f.state === 'merged' && !f.lost.length) continue;
    const what = f.state === 'conflict' ? `${f.conflicts} ${f.conflicts === 1 ? 'conflict' : 'conflicts'}` : f.state;
    print(`  ${f.repo} ${f.file}: ${what}${f.lost?.length ? `; no longer there: ${f.lost.join(', ')}` : ''}`);
  }
  print();
  const { changed, looked } = headers;
  print(`${looked} headers our own files include: ${changed.length} changed`);
  for (const h of changed.filter((x) => x.isGone || x.lost.length)) {
    print(
      `  ${h.repo} ${h.file}: ${h.isGone ? 'gone' : `no longer there: ${h.lost.join(', ')}`} (${h.users.join(', ')})`,
    );
  }
}

async function tryVersion(version, into) {
  gitVersion();
  const tree = new Tree(SRC);
  const deps = tree.text('chromium', 'DEPS');
  const from = { brave: braveOf(tree), chromium: chromiumOf(tree.text('brave', 'package.json')), ...partsOf(deps) };
  const to = { brave: version };
  const upstream = new Upstream(path.join(into, 'downloaded'), to);
  const found = await upstream.text('brave', 'package.json');
  if (found === undefined) throw new Error(`Brave has no version ${version}`);
  to.chromium = chromiumOf(found);
  Object.assign(to, partsOf(await upstream.text('chromium', 'DEPS')));
  const patches = Object.fromEntries(
    Object.entries(REPOS).map(([repo, { patch }]) => [
      repo,
      fs.readFileSync(path.join(ENGINE, 'patches', patch), 'utf8'),
    ]),
  );
  const folder = new Folder(path.join(into, 'work'));
  const newer = besides(tree, upstream, from, to);
  const files = await patchesIn(tree, newer, folder, patches);
  const headers = await changedHeaders(tree, newer, folder, headersOf(ownFiles()));
  folder.remove();
  for (const { repo, file, text } of files.filter((f) => f.text !== undefined)) {
    const target = path.join(into, 'merged', REPOS[repo].dir, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
  }
  const report = { from, to, files: files.map(({ text: _, ...f }) => f), headers };
  fs.writeFileSync(path.join(into, 'report.json'), JSON.stringify(report, null, 1));
  told(report);
  print(`\nThe files as they would be, and report.json: ${into}`);
}

if (process.argv[1] === import.meta.filename) {
  const [what, version, folder] = process.argv.slice(2);
  if (what === 'look') {
    const newest = `v${(await (await fetch(NEWEST)).text()).trim()}`;
    print(`here ${braveOf(new Tree(SRC))}, newest release ${newest}`);
  } else if (what === 'try' && /^v?\d+\.\d+\.\d+$/.test(version ?? '')) {
    const tag = `v${version.replace(/^v/, '')}`;
    await tryVersion(tag, path.resolve(folder ?? path.join(ROOT, 'data/update', tag)));
  } else throw new Error('usage: update.js look | try <version> [folder]');
}
