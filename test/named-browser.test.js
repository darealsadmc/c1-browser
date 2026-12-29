// A browser that is named and missing is an error. Another one in its place would be the installed Brave of the person.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { findBrave } from '../src/browser.js';

test('a named browser is taken as it is or not at all', (t) => {
  const before = process.env.C1_BROWSER;
  t.after(() => {
    if (before === undefined) delete process.env.C1_BROWSER;
    else process.env.C1_BROWSER = before;
  });
  process.env.C1_BROWSER = process.execPath;
  assert.equal(findBrave(), process.execPath);
  process.env.C1_BROWSER = path.join(import.meta.dirname, 'none.exe');
  assert.throws(findBrave, /Brave not found: C1_BROWSER names .*none\.exe, which is not there/);
});
