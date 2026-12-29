// What a page was told about the computer, and answers that cannot both be true. The recordings are made up, so every
// contradiction in them is known.
import assert from 'node:assert/strict';
import test from 'node:test';
import { identityOf } from '../src/identity.js';
import { Session } from '../src/session.js';
import { BRANDS, WINDOWS, computer } from './computer.js';

function told(other, headers, high) {
  const session = new Session();
  session.feed(computer(other, headers, high));
  session.end();
  return identityOf(session);
}
const found = (r) => r.contradictions.map((c) => [c.topic, c.sure]);

test('one computer has no contradiction, and what was compared is told', () => {
  const r = told();
  assert.deepEqual(found(r), []);
  const asked = Object.fromEntries(r.topics.map((t) => [t.topic, t.asked]));
  assert.ok(asked.system >= 5 && asked.engine >= 4 && asked['browser version'] >= 3 && asked.language === 2);
});

for (const [name, other, headers, expected] of [
  ['a Mac that says it is Windows', { 'Navigator.platform': 'MacIntel' }, {}, 'system'],
  ['a header of another system', {}, { 'sec-ch-ua-platform': '"Linux"' }, 'system'],
  ['graphics that only Windows has', graphics('ANGLE (Apple, ANGLE Metal Renderer: Apple M1)'), {}, 'system'],
  ['another version in the header', {}, { 'sec-ch-ua': BRANDS.replaceAll('140', '139') }, 'browser version'],
  ['another engine', { 'Navigator.vendor': 'Apple Computer, Inc.' }, {}, 'engine'],
  ['another number in a worker', { 'WorkerNavigator.hardwareConcurrency': 4 }, {}, 'processors'],
  ['another language', { 'Navigator.language': 'fr-FR' }, {}, 'language'],
  ['a phone in the header', {}, { 'sec-ch-ua-mobile': '?1' }, 'mobile'],
  ['more room than the screen has', { 'Screen.availWidth': 2560 }, {}, 'screen'],
])
  test(`contradiction: ${name}`, () => {
    const r = told(other, headers);
    assert.deepEqual(found(r), [[expected, expected !== 'processors']]);
    const [{ sides }] = r.contradictions;
    assert.ok(sides.length > 1 && sides.every((s) => s.answers.length && s.says));
  });
function graphics(value) {
  return { 'WebGLRenderingContext.getParameter': value };
}

test('one answer can mean several things', () => {
  // Android says Linux there. A page on a computer with Direct3D names it.
  const android = WINDOWS.replace('Windows NT 10.0; Win64; x64', 'Linux; Android 15');
  const all = { 'Navigator.userAgent': android, 'Navigator.appVersion': android.replace('Mozilla/', '') };
  const headers = { 'user-agent': android, 'sec-ch-ua-platform': '"Android"' };
  const r = told({ ...all, 'Navigator.platform': 'Linux armv81', 'NavigatorUAData.platform': 'Android' }, headers);
  assert.deepEqual(found(r), []);
  assert.deepEqual(
    found(told(graphics('ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)'))),
    [],
  );
});

test('an offset has to be one of the zone, in summer or in winter', () => {
  const zone = (timeZone) => ({ 'Intl.DateTimeFormat.resolvedOptions': { timeZone, locale: 'de-DE' } });
  const of = (offset, name) => found(told({ ...zone(name), 'Date.getTimezoneOffset': offset }));
  assert.deepEqual(of(-60, 'Europe/Berlin'), []);
  assert.deepEqual(of(-120, 'Europe/Berlin'), []);
  assert.deepEqual(of(300, 'Europe/Berlin'), [['time zone', false]]);
  assert.deepEqual(of(300, 'America/New_York'), []);
  assert.deepEqual(of(300, 'Nowhere/Land'), [], 'an unknown zone says nothing');
});

test('a shorter list in the header is only a place to look at', () => {
  const r = told({ 'Navigator.languages': ['de-DE', 'de', 'en'] });
  assert.deepEqual(found(r), [['languages', false]]);
  assert.match(r.contradictions[0].why, /shorter list/);
});

test('what the promise of getHighEntropyValues became is compared as well', () => {
  const high = { architecture: 'x86', brands: [], mobile: false, platform: 'Windows', uaFullVersion: '140.0.7339.80' };
  assert.deepEqual(found(told({}, {}, high)), []);
  assert.deepEqual(found(told({}, {}, { ...high, platform: 'macOS' })), [['system', true]]);
  assert.deepEqual(found(told({}, {}, { ...high, uaFullVersion: '139.0.1.2' })), [['browser version', true]]);
  assert.deepEqual(found(told({}, { 'sec-ch-ua-arch': '"arm"' }, high)), [['architecture', true]]);
});
