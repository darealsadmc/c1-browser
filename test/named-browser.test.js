// A browser that is named and missing is an error. Another one in its place would be the installed Brave of the person.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { findBrave, launch, launchQuiet } from '../src/browser.js';

const MISSING = /Brave not found: C1_BROWSER names .*, which is not there/;
// Every place where a browser is looked for. Windows finds PROGRAMFILES when it is asked for ProgramFiles.
const PLACES = ['C1_BROWSER', 'C1_SRC', 'ProgramFiles', 'LOCALAPPDATA', 'ProgramFiles(x86)'];
const isPlace = (name) => PLACES.some((place) => place.toLowerCase() === name.toLowerCase());

function name(t, browser) {
  const before = process.env.C1_BROWSER;
  t.after(() => {
    if (before === undefined) delete process.env.C1_BROWSER;
    else process.env.C1_BROWSER = before;
  });
  process.env.C1_BROWSER = browser;
}

test('a named browser is taken as it is or not at all', (t) => {
  name(t, process.execPath);
  assert.equal(findBrave(), process.execPath);
  process.env.C1_BROWSER = path.join(import.meta.dirname, 'none.exe');
  assert.throws(findBrave, MISSING);
  process.env.C1_BROWSER = import.meta.dirname;
  assert.throws(findBrave, MISSING, 'a folder');
});

test('no other browser is started in its place', async (t) => {
  name(t, path.join(import.meta.dirname, 'none.exe'));
  assert.throws(() => launchQuiet('about:blank'), MISSING);
  await assert.rejects(launch({ headless: true }), MISSING);
});

test('a script for developers starts no browser that nobody named, and says so in one line', (t) => {
  // Empty places, so that a fault here starts none either.
  const nowhere = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-nowhere-'));
  t.after(() => fs.rmSync(nowhere, { recursive: true, force: true }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !isPlace(key)));
  delete env.NODE_TEST_CONTEXT;
  for (const place of PLACES.slice(1)) env[place] = nowhere;
  const script = path.join(import.meta.dirname, '../scripts/speed.js');
  const run = spawnSync(process.execPath, [script, '1'], { env, encoding: 'utf8', timeout: 60_000 });
  assert.deepEqual([run.status, run.stderr.trim().split('\n').length], [1, 1], run.stderr);
  assert.match(run.stderr, /^Set C1_BROWSER/);
  assert.equal(run.stdout, '');
});
