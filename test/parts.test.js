// What GitHub says about a run of the tests: nothing that did not run may look as if it had passed.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { filesOf, summaryOf } from './parts.js';

const passed = { ok: true, name: 'a' };
const fileOf = (name, tests, ok = true) => ({ name, ok, code: ok ? 0 : 1, seconds: 1, tests });
const expected = { run: ['a.test.js', 'b.test.js'], browser: ['c.test.js'] };

test('every test file is either run or named as one that needs a browser', (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-parts-'));
  t.after(() => fs.rmSync(folder, { recursive: true }));
  for (const name of ['a.test.js', 'b.test.js', 'new.test.js', 'helper.js'])
    fs.writeFileSync(path.join(folder, name), '');
  const list = (...names) =>
    fs.writeFileSync(path.join(folder, 'needs-browser.txt'), ['# why', ...names, ''].join('\r\n'));
  list('b.test.js');
  assert.deepEqual(filesOf(folder), { run: ['a.test.js', 'new.test.js'], browser: ['b.test.js'] });
  list('b.test.js', 'gone.test.js');
  assert.throws(() => filesOf(folder), /not there: gone\.test\.js/);
});

test('a whole run is good, and says what was skipped and not run', () => {
  const skipped = { ok: true, name: 'b', skip: 'hook not built' };
  const { ok, text } = summaryOf([fileOf('a.test.js', [passed, skipped]), fileOf('b.test.js', [skipped])], expected);
  assert.equal(ok, true);
  assert.match(text, /^## 1 tests passed, 0 failed, 2 skipped/);
  assert.match(text, /\| 2 \| 2 \| hook not built \|/);
  assert.match(text, /1 files were not run, because they need our browser/);
  assert.match(text, /- c\.test\.js/);
  assert.match(text, /- b\.test\.js: hook not built/);
});

test('a test that failed and is marked as not finished is named, not counted as passed', () => {
  const todo = { ok: false, name: 'later', todo: 'not seen passing yet' };
  const { ok, text } = summaryOf([fileOf('a.test.js', [passed, todo]), fileOf('b.test.js', [passed])], expected);
  assert.equal(ok, true);
  assert.match(text, /^## 2 tests passed, 0 failed, 0 skipped/);
  assert.match(text, /not finished: a\.test\.js, later/);
});

test('a part without a report, a file that broke and a missing core make the run fail', () => {
  const a = fileOf('a.test.js', [passed]);
  const missing = summaryOf([a], expected);
  assert.equal(missing.ok, false);
  assert.match(missing.text, /\*\*Not run\*\*: b\.test\.js/);
  const broken = summaryOf([a, fileOf('b.test.js', [], false)], expected);
  assert.equal(broken.ok, false);
  assert.match(broken.text, /\*\*Failed\*\*: b\.test\.js, no test in it ran/);
  const skip = 'core/ is not built: cargo build --release';
  const unbuilt = summaryOf([a, fileOf('b.test.js', [{ ok: true, name: 'b', skip }])], expected);
  assert.equal(unbuilt.ok, false);
  assert.match(unbuilt.text, /1 tests found no core/);
});

test('every file that opens our browser is in the list, also when a file it uses does', () => {
  const folder = import.meta.dirname;
  const listed = new Set(fs.readFileSync(path.join(folder, 'needs-browser.txt'), 'utf8').split(/\r?\n/));
  const known = new Map(); // Name -> whether it or a file it uses opens the browser
  const opens = (name) => {
    if (name === 'c1-page.js') return true;
    if (known.has(name)) return known.get(name);
    known.set(name, false); // For files that use each other
    const text = fs.readFileSync(path.join(folder, name), 'utf8');
    const used = [
      ...text.matchAll(/^(?:import|export|\}) .*from '\.\/([\w.-]+\.js)'|^import '\.\/([\w.-]+\.js)'/gm),
    ].map(([, file, alone]) => file ?? alone);
    // Or it starts our build itself: a file that only wants to know whether one is there does not open it
    const starts = /^const skip = .*testBuild\(\)/m.test(text) && /\blaunch\(/.test(text);
    known.set(name, starts || used.some(opens)); // prettier-ignore
    return known.get(name);
  };
  const names = fs.readdirSync(folder).filter((name) => name.endsWith('.test.js') && opens(name));
  assert.ok(names.length > 90, `${names.length}`);
  assert.deepEqual(names.filter((name) => !listed.has(name)), []); // prettier-ignore
});
