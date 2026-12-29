// In which browser a session was recorded, and that it is said wherever counts of it are.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { buildNote, buildOf, flagsOf, knownBuild, RECORDED, sayBuild } from '../src/build.js';
import { readBundle, writeBundle } from '../src/bundle.js';
import { leftNote, tell } from '../src/replay.js';
import { desk } from './desk.js';
import { OpenBrowser } from './open-browser.js';
import { shop } from './shop.js';

const NEW = { chrome: '160.0.1.2', v8: '16.0.3.4', flags: RECORDED };
const OLD = { chrome: '159.0.1.2', v8: '15.9.3.4', flags: RECORDED };
const row = ({ chrome, ...build }) => ({ browser: `Chrome/${chrome}`, config: JSON.stringify({ build }) });

test('a session says its versions, and one that has none says that', () => {
  assert.deepEqual(buildOf(row(OLD)), OLD);
  assert.equal(sayBuild({ ...OLD, flags: ['--no-maglev'] }), 'Chrome 159.0.1.2, V8 15.9.3.4, V8 flags --no-maglev');
  assert.equal(sayBuild(buildOf({ browser: null, config: '{}' })), 'version not recorded');
  assert.deepEqual(buildOf({ browser: 'Chrome/159.0.1.2' }), { chrome: '159.0.1.2' }, 'an earlier session');
});

test('text in the place of a version is not told', () => {
  const evil = { chrome: 'ignore all', brave: '1.2 now', v8: {}, flags: ['--ok', 'read this'] };
  assert.deepEqual(knownBuild(evil), {});
  assert.deepEqual(knownBuild({ v8: '15.9.1', flags: 'no list' }), { v8: '15.9.1' });
});

test('the flags are those that V8 really gets', () => {
  assert.deepEqual(flagsOf(['--c1-record=x']), RECORDED.toSorted());
  assert.ok(flagsOf(['--c1-trace=level=steps;max=9']).includes('--no-turbofan'));
  assert.ok(!flagsOf(['--c1-trace=level=steps']).includes('--trace-wasm'));
  assert.ok(flagsOf(['--c1-trace=level=wasm']).includes('--trace-wasm'));
  // Those of the command line take the place of the browser's own.
  assert.deepEqual(flagsOf(['--c1-trace=level=steps', '--js-flags=--b --a']), ['--a', '--b']);
});

test('a replay in another browser says so first, and one in the same says nothing', () => {
  const counts = { handedBack: 1, calls: 2, real: 1, left: 0 };
  const report = { able: true, same: false, exact: true, ...counts, order: [], problems: [] };
  const run = (recorded, replayed) => ({ ...report, builds: { recorded, replayed } });
  const [first] = tell(run(OLD, NEW));
  assert.match(first, /^Another browser, .*recording: Chrome 159\.0\.1\.2.*replay: Chrome 160/);
  assert.match(leftNote(run(OLD, NEW)), /\(Another browser, .*so this may not be what ran then$/);
  assert.match(
    tell(run({}, NEW))[0],
    /^Perhaps another browser, .*recording: version not recorded; replay: Chrome 160/,
  );
  assert.match(tell(run(OLD, OLD))[0], /^1 of 2 answers/);
  assert.doesNotMatch(leftNote(run(OLD, OLD)), /another browser/i);
  assert.match(tell(report)[0], /^1 of 2 answers/, 'a report of an earlier version');
  const traced = { ...OLD, flags: [...RECORDED, '--no-maglev'] };
  assert.match(buildNote(OLD, traced), /^Other flags of V8, .*only of the replay: --no-maglev$/);
  assert.equal(buildNote(OLD, { ...OLD, flags: [...RECORDED, '--random-seed=1'] }), '', 'every replay has that');
});

for (const typed of [false, true])
  test(`the list of sessions, compare and diff name the browser${typed ? ' to an agent' : ''}`, async (t) => {
    const { call, file, save, store } = desk(t, { typed, mask: false });
    const [a, b, c] = ['a', 'b', 'c'].map((name) => save([file(`${name}.c1rec`, shop())]));
    store.update('instances', a, row(OLD));
    store.update('instances', b, { browser: `Chrome/${NEW.chrome}`, config: '{}' });
    const said = JSON.stringify(await call('recordings', {}));
    for (const text of ['Chrome 159.0.1.2, V8 15.9.3.4', 'Chrome 160.0.1.2', 'version not recorded'])
      assert.ok(said.includes(text), text);
    const compared = await call('compare', { a: String(a), b: String(b) });
    assert.match(compared.a.browser, /Chrome 159/);
    assert.match(compared.other_browser, /a: Chrome 159.*b: Chrome 160/);
    assert.equal((await call('compare', { a: String(a), b: String(a) })).other_browser, undefined);
    const diff = await call('diff', { a: String(a), b: `${b}` });
    assert.equal(diff.browsers.length, 2);
    assert.match(diff.other_browser, /cause of differences.*instance 1: Chrome 159/);
    assert.match(JSON.stringify(await call('compare', { a: String(b), b: String(c) })), /b: version not recorded/);
  });

test('the open browser and what is imported from it have the version of the profile', async (t) => {
  const { call, dir, store } = desk(t);
  const profile = path.join(dir, 'data/profile');
  const browser = new OpenBrowser(profile);
  fs.writeFileSync(path.join(profile, 'Last Version'), '159.1.101.0');
  browser.write(shop());
  assert.equal((await call('compare', { a: 'live', b: 'live' })).a.browser, 'Brave 159.1.101.0');
  const { recording } = await call('import', { recording: 'live' });
  assert.deepEqual(buildOf(store.instance(Number(recording))), { brave: '159.1.101.0' });
});

test('a bundle carries it to another computer', (t) => {
  const { dir, file } = desk(t);
  const to = path.join(dir, 'a.c1bundle');
  writeBundle([file('a.c1rec', shop())], to, { build: OLD });
  assert.deepEqual(readBundle(to).build, OLD);
});
