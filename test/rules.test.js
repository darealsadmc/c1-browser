// The rules somebody sets on the C1 page.
import assert from 'node:assert/strict';
import test from 'node:test';
import { parseRules, stopRule } from '../src/rules.js';

test('stops from an older file still work, and bad ones are left out', () => {
  const { stop } = parseRules(
    '{"stop":["Navigator.userAgent",{"name":"Screen.width","site":"https://a.test:8080/x","skip":"3"},{"site":"no name"},7,null]}',
  );
  assert.deepEqual(stop, [
    { name: 'Navigator.userAgent', site: '', script: '', function: '', skip: 0 },
    { name: 'Screen.width', site: 'a.test', script: '', function: '', skip: 3 },
  ]);
});

test('a number of uses to skip is always a whole number', () => {
  for (const [given, wanted] of [
    ['', 0],
    ['x', 0],
    [-4, 0],
    [2.7, 2],
    [Infinity, 1e9],
  ])
    assert.equal(stopRule({ name: 'a', skip: given }).skip, wanted);
});

test('text that is not JSON means no rules', () => assert.deepEqual(parseRules('{'), { watch: [], stop: [] }));
