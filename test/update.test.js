// What an update of Brave does to our changes, with small repositories in place of the real ones.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Folder, namesIn, partsOfPatch } from '../scripts/carry.js';
import { besides, changedHeaders, headersOf, patchesIn } from '../scripts/update.js';
import { chromiumOf, partsOf, REPOS, Tree, Upstream } from '../scripts/upstream.js';

const lines = (n, change = {}) => Array.from({ length: n }, (_, i) => change[i] ?? `line${i}();`).join('\n') + '\n';

function desk(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-update-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const src = path.join(dir, 'src');
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'user.name=x', '-c', 'user.email=x', ...args], { cwd, stdio: 'pipe' }).toString(); // prettier-ignore
  const write = (root, files) => {
    for (const [name, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
      fs.writeFileSync(path.join(root, name), text);
    }
  };
  // A repository with these files, then with our changes in them. Gives our patch.
  const repo = (name, old, ours = {}) => {
    const root = path.join(src, REPOS[name].dir);
    fs.mkdirSync(root, { recursive: true });
    git(root, 'init', '-q');
    write(root, old);
    git(root, 'add', ...Object.keys(old));
    git(root, 'commit', '-q', '-m', 'old');
    write(root, ours);
    return git(root, 'diff', '--no-color');
  };
  // The patch that turns one text into another, as Brave keeps them.
  const patch = (file, from, to) => {
    const root = fs.mkdtempSync(path.join(dir, 'patch-'));
    git(root, 'init', '-q');
    write(root, { [file]: from });
    git(root, 'add', '.');
    write(root, { [file]: to });
    return git(root, 'diff', '--no-color');
  };
  const folder = new Folder(path.join(dir, 'work'));
  return { dir, src, repo, patch, folder, tree: new Tree(src) };
}
// A newer version: { 'repo file': text }
const newer = (files) => ({ text: async (repo, file) => files[`${repo} ${file}`] });

test('our changes of every file are carried over, and Brave\u2019s own are not taken for ours', async (t) => {
  const x = desk(t);
  const old = { 'a/same.cc': lines(20), 'a/moves.cc': lines(20), 'a/fight.cc': lines(20), 'a/gone.cc': lines(20), 'a/both.cc': lines(20) }; // prettier-ignore
  const theirs = x.patch('a/both.cc', lines(20), lines(20, { 3: 'BraveOld();' }));
  const chromium = x.repo('chromium', old, {
    'a/same.cc': lines(20, { 5: 'C1Same();' }),
    'a/moves.cc': lines(20, { 15: 'C1Moves(line2);' }),
    'a/fight.cc': lines(20, { 5: 'C1Fight();' }),
    'a/gone.cc': lines(20, { 5: 'C1Gone();' }),
    'a/both.cc': lines(20, { 3: 'BraveOld();', 12: 'C1Both();' }),
  });
  x.repo('brave', { 'patches/a-both.cc.patch': theirs });
  const both = lines(20, { 1: 'upstream();' });
  const upstream = newer({
    'chromium a/same.cc': lines(20),
    'chromium a/moves.cc': `new_first();\n${lines(20, { 2: 'renamed();' })}`,
    'chromium a/fight.cc': lines(20, { 5: 'theirs();' }),
    'chromium a/both.cc': both,
    'brave patches/a-both.cc.patch': x.patch('a/both.cc', both, lines(20, { 1: 'upstream();', 3: 'BraveNew();' })),
  });
  const found = await patchesIn(x.tree, upstream, x.folder, { chromium });
  const by = Object.fromEntries(found.map((f) => [f.file.slice(2, -3), f]));
  assert.deepEqual(
    Object.entries(by).map(([name, f]) => [name, f.state, f.conflicts]),
    [
      ['both', 'merged', 0],
      ['fight', 'conflict', 1],
      ['gone', 'gone', undefined],
      ['moves', 'merged', 0],
      ['same', 'same', undefined],
    ],
  );
  assert.equal(by.same.text, lines(20, { 5: 'C1Same();' }));
  assert.equal(by.both.text, lines(20, { 1: 'upstream();', 3: 'BraveNew();', 12: 'C1Both();' }));
  assert.deepEqual(by.moves.lost, ['line2'], 'it merged, and would still not compile');
  // The tree is as it was.
  assert.equal(fs.readFileSync(path.join(x.src, 'a/same.cc'), 'utf8'), lines(20, { 5: 'C1Same();' }));
});

test('a header our own files stand on is named when it loses a name they use', async (t) => {
  const x = desk(t);
  x.repo('chromium', { 'base/kept.h': 'int Kept();\n', 'base/less.h': 'int UsedHere();\nint NotUsed();\n', 'ui/x.mojom': 'Old\n', 'base/away.h': '' }); // prettier-ignore
  x.repo('v8', { 'src/api/api.h': 'void ApiCall();\n' });
  const text = ['base/kept.h', 'base/less.h', 'ui/x.mojom-blink.h', 'base/away.h', 'made/while_building.h'].map((h) => `#include "${h}"`).join('\n'); // prettier-ignore
  const headers = headersOf([
    { name: path.join('brave', 'one.cc'), text: `${text}\nUsedHere();` },
    { name: path.join('v8-src', 'src', 'two.cc'), text: '#include "src/api/api.h"\n#include "../ours.h"\nApiCall();' },
  ]);
  const files = { 'chromium base/kept.h': 'int Kept();\n', 'chromium base/less.h': 'int Other();\n', 'chromium ui/x.mojom': 'New\n', 'v8 src/api/api.h': 'void Else();\n' }; // prettier-ignore
  const upstream = newer(files);
  const { changed, looked } = await changedHeaders(x.tree, upstream, x.folder, headers);
  assert.equal(looked, 6);
  assert.deepEqual(
    changed.map((h) => [h.file, h.isGone ?? false, h.lost]),
    [
      ['base/less.h', false, ['UsedHere']],
      ['ui/x.mojom', false, []],
      ['base/away.h', true, []],
      ['src/api/api.h', false, ['ApiCall']],
    ],
  );
});

test('nothing is downloaded for what kept its version', async (t) => {
  const x = desk(t);
  const chromium = x.repo('chromium', { 'a/one.cc': lines(20) }, { 'a/one.cc': lines(20, { 5: 'C1();' }) });
  x.repo('brave', { 'package.json': '{}' });
  const asked = [];
  const text = async (repo, file) => void asked.push(`${repo} ${file}`);
  const [from, to] = [{ brave: 'v1', chromium: '159' }, { brave: 'v2', chromium: '159' }]; // prettier-ignore
  const upstream = besides(x.tree, { text }, from, to);
  const [found] = await patchesIn(x.tree, upstream, x.folder, { chromium });
  assert.equal(found.state, 'same');
  const headers = headersOf([{ name: 'one.cc', text: '#include "a/one.cc"' }]);
  assert.deepEqual((await changedHeaders(x.tree, upstream, x.folder, headers)).changed, []);
  assert.deepEqual(asked, ['brave patches/a-one.cc.patch']);
});

test('versions are read from what Brave and Chromium say, and a file is asked for once', async (t) => {
  const x = desk(t);
  assert.equal(chromiumOf('{"config":{"projects":{"chrome":{"tag":"159.0.1.2"}}}}'), '159.0.1.2');
  const [a, b] = ['a'.repeat(40), 'b'.repeat(40)];
  const deps = `vars = {\n 'v8_revision': '${a}',\n}\n'src/third_party/perfetto':\n Var('chromium_git') + '/external/github.com/google/perfetto.git' + '@' + '${b}',`;
  assert.deepEqual(partsOf(deps), { v8: a, perfetto: b });
  const asked = [];
  const ask = async (url) => {
    asked.push(url);
    if (url.includes('gone')) return { status: 404 };
    if (asked.length === 1) return { status: 429 };
    return { ok: true, status: 200, text: async () => 'text \u00e9' };
  };
  const upstream = new Upstream(path.join(x.dir, 'downloaded'), { chromium: '1.2.3.4' }, ask);
  for (let i = 0; i < 2; i++) {
    assert.equal(await upstream.text('chromium', 'a/b.cc'), 'text \u00e9');
    assert.equal(await upstream.text('chromium', 'a/gone.cc'), undefined);
  }
  const url = 'https://raw.githubusercontent.com/chromium/chromium/1.2.3.4/a';
  assert.deepEqual(asked, [`${url}/b.cc`, `${url}/b.cc`, `${url}/gone.cc`]);
});

test('only names of the code count', () => {
  const text =
    '// Comment here\n#include "base/file_name.h"\n/* two\nlines */ return Called("in a text \\" more", kValue);';
  assert.deepEqual([...namesIn(text)], ['Called', 'kValue']);
});

test('the patches we keep are taken apart file by file', () => {
  for (const { patch } of Object.values(REPOS)) {
    const text = fs.readFileSync(new URL(`../engine/patches/${patch}`, import.meta.url), 'utf8');
    const parts = partsOfPatch(text);
    assert.equal(parts.size, text.match(/^diff --git /gm).length, patch);
    assert.equal([...parts.values()].join(''), text);
  }
});
