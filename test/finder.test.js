// The search box: what fits best stands first, and a function is found by its name in the code.
import assert from 'node:assert/strict';
import test from 'node:test';
import { best, Finder, wordsOf } from '../src/finder.js';
import { setGiven } from '../src/names.js';
import { Session } from '../src/session.js';
import { Site } from './shop.js';

function shop() {
  const site = new Site();
  const line = site.script(
    'https://cdn.example/pack.js',
    'function sign(a) {}\nconst seal = (b) => { return b; }; const bare = (c) => c;\nsign(seal(1));',
  );
  site.read(line(1), 'Navigator', 'userAgent', 'Something');
  site.request(line(1), 'https://collect.example/v1/signals?x=1', { method: 'POST', body: '{}' });
  site.request(line(2), 'https://shop.example/font.woff2');
  const session = new Session();
  session.feed(site.end());
  session.end();
  return session;
}

test('what begins with the word stands before what only holds it', () => {
  const { total, rows } = best(['design', 'sign', 'signature', 'reSign', 'x'], wordsOf('SIGN'), String);
  assert.deepEqual([total, rows], [4, ['sign', 'signature', 'reSign', 'design']]);
  assert.equal(best(['a b', 'b a', 'a'], wordsOf('a b'), String).total, 2, 'all words must fit');
});

test('requests, scripts, functions and APIs are found by any part of their name', async () => {
  const finder = new Finder(shop());
  const found = async (text) => (await finder.find(text)).map((g) => [g.kind, g.total, g.rows[0].name]);
  assert.deepEqual(await found('sign'), [
    ['request', 1, 'POST /v1/signals?x=1'],
    ['function', 1, 'sign'],
  ]);
  assert.deepEqual(await found('collect post'), [['request', 1, 'POST /v1/signals?x=1']]);
  assert.deepEqual(await found('useragent'), [['API', 1, 'Navigator.userAgent']]);
  assert.deepEqual(await found('nothing like it'), []);
  const [{ rows }] = await finder.find('seal');
  assert.deepEqual([rows[0].name, rows[0].about, rows[0].offset], ['seal', 'pack.js', 33]);
  assert.deepEqual(await found('bare'), [['function', 1, 'bare']], 'an arrow function without braces');
});

test('a function is found by the name somebody gave it, and by the one it has', async (t) => {
  const session = shop();
  const finder = new Finder(session);
  const [script] = session.scripts;
  const rows = async (text) => (await finder.find(text)).find((g) => g.kind === 'function')?.rows ?? [];
  assert.deepEqual(await rows('makeToken'), []);
  t.after(() => setGiven([]));
  setGiven([{ script: script.id, start: 33, name: 'makeToken' }]);
  const wanted = [{ id: script.id, offset: 33, name: 'makeToken', about: 'seal  pack.js' }];
  assert.deepEqual(await rows('maketoken'), wanted);
  assert.deepEqual(await rows('seal'), wanted);
  assert.equal((await rows('sign'))[0].name, 'sign');
});

test('a question nobody waits for any more ends', async () => {
  const pause = () => Promise.reject(new Error('Something else was asked'));
  await assert.rejects(new Finder(shop()).find('a', { pause }), /Something else/);
});
