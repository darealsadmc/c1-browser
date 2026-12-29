// Which reading a value is said to come from.
import assert from 'node:assert/strict';
import test from 'node:test';
import { explained } from '../src/sources.js';

const hold = (from, name, text, more = {}) => ({ from, name, text, how: 'inside a longer text', sure: false, ...more });
const names = ({ best, others }) => [best.map((h) => h.name), others.map((h) => h.name)];

test('two readings that make up the whole value win over one that is equal by accident', () => {
  const holds = [
    hold(1, 'Element.clientHeight', '491'),
    hold(2, 'Window.innerHeight', '491'),
    hold(3, 'Window.innerWidth', '728'),
  ];
  assert.deepEqual(names(explained('728x491', holds)), [
    ['Window.innerWidth', 'Window.innerHeight'],
    ['Element.clientHeight'],
  ]);
  // Something else is in the value too, so nothing explains all of it.
  assert.equal(explained('728x491x24', holds).best.length, 1);
  assert.equal(explained('id-728x491', holds).best.length, 1);
});

test('otherwise the most certain one stands first', () => {
  const holds = [
    hold(1, 'Element.clientWidth', '1920'),
    hold(2, 'Screen.width', '1920', { how: 'as it is' }),
    hold(3, 'Navigator.userAgent', 'Mozilla/5.0 (Windows)', { sure: true }),
  ];
  assert.deepEqual(names(explained('Mozilla/5.0 (Windows)', holds)), [
    ['Navigator.userAgent'],
    ['Screen.width', 'Element.clientWidth'],
  ]);
  assert.deepEqual(names(explained('1920', holds.slice(0, 2))), [['Screen.width'], ['Element.clientWidth']]);
});
