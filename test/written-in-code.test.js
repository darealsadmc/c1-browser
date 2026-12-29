// A text that stands in the code of a script in another spelling is found there, with its place.
import assert from 'node:assert/strict';
import test from 'node:test';
import { desk } from './desk.js';
import { Site } from './shop.js';

const ADDRESS = 'https://files.example/77aa/token/91';
const SPELLINGS = {
  'as it is': ADDRESS,
  '\\/': ADDRESS.replaceAll('/', '\\/'),
  '\\x2f': ADDRESS.replaceAll('/', '\\x2f'),
  '\\u002f': ADDRESS.replaceAll('/', '\\u002f'),
  '\\u{2f}': ADDRESS.replaceAll('/', '\\u{2f}'),
  '\\057': ADDRESS.replaceAll('/', '\\057'),
};
for (const [name, written] of Object.entries(SPELLINGS))
  for (const quote of ['"', '`'])
    test(`${name} in ${quote}`, async (t) => {
      if (name === '\\057' && quote === '`') return; // No such sign there
      const { call, file } = desk(t);
      const site = new Site();
      const source = `var a = 1;\nvar config = {u: ${quote}${written}${quote}};`;
      const at = site.script('https://cdn.example/a.js', source);
      site.read(at(1), 'Screen', 'get width', 5);
      const recording = file('a.c1rec', site.end());
      const { code } = await call('find', { recording, text: ADDRESS });
      assert.equal(code.items.length, 1);
      const [{ offset, line }] = code.items[0].places;
      assert.deepEqual([offset, line], [source.indexOf('https'), 2]);
    });
