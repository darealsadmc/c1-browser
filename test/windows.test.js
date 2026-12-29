// No window of C1 is left out of test/windows-*.test.js.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { nameOf, PLACES } from './every-window.js';

// The page's own files need the page, so the list is read as text.
const RAIL = fs.readFileSync(`${import.meta.dirname}/../interface/rail.js`, 'utf8');
const VIEWS = [.../GROUPS = \{(.*?)\n\};/s.exec(RAIL)[1].matchAll(/'(\w+)'/g)].map(([, name]) => name);

test('every view has a place in every-window.js, and every place is tried by one file', () => {
  assert.ok(VIEWS.length >= 16);
  const views = new Set(PLACES.map((p) => p.view));
  assert.deepEqual(VIEWS.filter((v) => !views.has(v)), [], 'views without a place'); // prettier-ignore
  assert.deepEqual([...views].filter((v) => !VIEWS.includes(v)), [], 'places without a view'); // prettier-ignore
  const files = fs.readdirSync(import.meta.dirname).filter((f) => /^windows-.*\.test\.js$/.test(f));
  const tried = files.flatMap((f) => {
    const [, names] = /rulesIn\(([^)]*)\)/.exec(fs.readFileSync(`${import.meta.dirname}/${f}`, 'utf8'));
    return [...names.matchAll(/'([^']+)'/g)].map(([, name]) => name);
  });
  assert.deepEqual(tried.sort(), PLACES.map(nameOf).sort());
});
