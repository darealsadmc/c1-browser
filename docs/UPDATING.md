# Moving C1 to a newer Brave

Our changes are small and stand in few places, so most of an update is waiting for the build. This is the order that loses nothing. Only
one person at a time works in the source tree (`C:\src\c1\src`, or `src` under `C1_SRC`).

**Tried so far: steps 1 and 2.** Steps 3 to 7 are written from Brave's own `sync` script and from how C1 was built, and wait for the first
real update.

## 1. Look

    node scripts/update.js look

It says which version the tree has and which one Brave gives to everybody. Take a release, not a nightly version: Chromium is changed less.
Security updates of Brave come often, and C1 has their holes until it has moved too.

## 2. Try it without the tree

    node scripts/update.js try 1.101.68

It takes about half a minute. It reads the tree, downloads only the files we touch from the projects' mirrors on GitHub, and carries every
change of ours over in a folder of its own, by default `data/update/v1.101.68`. The tree is not changed, and a build can go on. Brave's own
patches for the same files are taken out of the comparison: ours are merged into the new Chromium file with Brave's new patch in it. It
prints

- files with **conflicts**, and files that are **gone**: these need a person. The files with the marks of `git merge-file` are in `merged/`;
- **no longer there**: names that our lines use and that stood in the old file, but not in the new one. Such a file merges and still does not
  compile;
- **headers our own files include** that lost a name we use. Nothing merges there, so nothing else would tell you.

`report.json` has the rest. Two trials on 29 December 2026, from Brave 1.101.67:

| To | Chromium | Our 118 files | Our own files' 261 headers |
|---|---|---|---|
| 1.101.68, the newest release | the same | 118 go over by themselves; one of them had changed | none changed |
| 1.104.33, a nightly version | 159 to 160 | 102 go over by themselves, 15 have conflicts, 1 is gone | 77 changed, 4 lost a name we use |

In the first trial the 117 files that Brave did not change came out byte for byte as they stand in the tree.

`report.json` does not have everything. It cannot see a function that kept its name and got other arguments, a changed `BUILD.gn` rule, a
new file of Chromium that does the work of one we record in. The last is the dangerous one, because everything compiles and something is
missing in the recording. The tests in step 6 are there for it.

## 3. Save

    node scripts/engine.js check      must say "in step"; otherwise `save` first
    git status                        nothing open in this repository

**Brave's sync throws away every edit in Chromium, V8 and Perfetto** (it runs `gclient sync --reset`). Without `save` and a commit our
changes would be gone.

## 4. Move the source

1. In `src/brave`: undo our edits (they are in `engine/patches/brave.patch`), get the tag, and put the branch `c1` on it.
2. `scripts\brave.cmd install`, then `scripts\brave.cmd run sync -D`. Brave's patches are in the files now, ours are not.

## 5. Build plain Brave, then ours

1. `scripts\brave.cmd run build` as it is. Copy the result with `node scripts/baseline.js <runtime_deps.txt> C:\src\c1\baseline-<version>`.
   The integrity gate compares C1 with a plain Brave of the **same** version; with the old one every change of Chromium looks like ours.
2. Copy `merged/` over `src`, after every conflict in it is solved.
3. `git -C src/v8 apply <this repository>/engine/patches/v8-release.patch`. A release build stops without it: V8 comes with a profile of
   its built-in functions, and it no longer fits those that we changed. With the patch V8 names them and builds them without a profile.
   `check` in step 5 says when the line is missing.
4. `node scripts/engine.js copy`, then `scripts\brave.cmd run build`. Changed files can be compiled alone first.
5. `node scripts/engine.js save`, `check`, and commit. That commit is the update.

Do not run `sync` again between 2 and 5: it would reset the files.

## 6. Test

1. `scripts\test-engine.cmd` and `node scripts/build-v8-hook.js` with its tests. Numbers of bytecodes can change with V8.
2. `npm test` with `C1_BROWSER` on the new build, and `test/integrity.test.js` against the new baseline.
3. Record a page you know with the old and the new browser, then `c1 compare <old> <new>`. An API that only the old one has is a place where
   Chromium moved the work to another file.
4. A recording of the old browser has to open. A replay, `compare` and `diff` say when the two sides did not run in the same browser: a
   difference can be the update's doing. That is known of sessions which C1 opened by itself, and of the open browser. A file alone says
   "version not recorded". Two builds of the engine with the same version of Brave cannot be told apart yet (PLAN.md).

Only then refresh `C:\src\c1\browser`, the copy for everyday use. The old baseline and the old copy stay until that has worked for some
days.

## 7. When it does not work

The old state is the commit before, the old tag and `engine/patches` of that commit. Steps 4 and 5 with the old version lead back to it.
