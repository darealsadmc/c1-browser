// Which browser is started when somebody named one.
import assert from 'node:assert/strict';
import test from 'node:test';
import { launch, launchQuiet } from '../src/browser.js';

const PLACES = ['C1_BROWSER', 'C1_SRC', 'ProgramFiles', 'ProgramFiles(x86)', 'LOCALAPPDATA'];

test('no other browser is started in place of a named one that is not there', async (t) => {
  const before = PLACES.map((name) => [name, process.env[name]]);
  t.after(() => {
    for (const [name, value] of before) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  for (const name of PLACES) process.env[name] = 'C:/nothing-here'; // So that a fault here starts none either
  assert.throws(() => launchQuiet('about:blank'), /C1_BROWSER names a program that is not there/);
  await assert.rejects(launch({ headless: true }), /C1_BROWSER names a program that is not there/);
});
