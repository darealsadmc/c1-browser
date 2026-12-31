// In a narrow column names are cut in the middle, and two names that differ never look the same.
import assert from 'node:assert/strict';
import test from 'node:test';
import { widthsOf } from '../interface/columns.js';
import { ShortNames } from '../interface/short-names.js';

test('a name that fits stays, a longer one keeps both ends', () => {
  const names = new ShortNames();
  assert.equal(names.of('shop.example', 12), 'shop.example');
  assert.equal(names.of('shop.example/assets/js/app.js', 16), 'shop.…/js/app.js');
  assert.equal(names.of('ab', 0), '');
  assert.equal(names.of('abc', 2), 'ab');
});

test('names that differ look different, whatever they are and however narrow it is', () => {
  const registers = Array.from({ length: 300 }, (_, i) => `registers[${i}]`);
  const middle = Array.from({ length: 300 }, (_, i) => `the.same.beginning.${i}.and.the.same.end`);
  const steps = Array.from({ length: 300 }, (_, i) => `step?n=${i}  shop.example/api`);
  for (const all of [registers, middle, steps])
    for (const letters of [6, 9, 12, 19]) {
      const names = new ShortNames();
      const short = all.map((name) => names.of(name, letters));
      assert.equal(new Set(short).size, all.length, `${letters} letters`);
      assert.ok(short.every((s) => s.length <= letters));
      assert.deepEqual(all.map((name) => names.of(name, letters)), short); // prettier-ignore
    }
});

test('what a request asked for stays whole, and its host is cut', () => {
  const names = new ShortNames();
  for (let i = 0; i < 40; i++)
    assert.match(names.of(`step?n=${i}  shop.example/api`, 16), new RegExp(`^step\\?n=${i}  s.*…`));
  const events = ['scroll', 'click', 'leave'].map((e) => names.of(`collect?v=2&en=${e}&cid=77&z=1  g.example`, 16));
  assert.ok(events[1].includes('click') && events[2].includes('leave'), events.join(' | '));
});

test('the methods of one interface stay apart', () => {
  const names = new ShortNames();
  const all = ['HTMLCanvasElement.toDataURL', 'HTMLCanvasElement.toBlob', 'HTMLCanvasElement.getContext'];
  const short = all.map((name) => names.of(name, 15));
  assert.deepEqual(short.map((s, k) => s.slice(-6) === all[k].slice(-6)), [true, true, true]); // prettier-ignore
});

test('the property of an API stays whole as long as it fits beside a part of its interface', () => {
  for (const [name, letters, short] of [
    ['Navigator.hardwareConcurrency', 25, 'Navi….hardwareConcurrency'],
    ['Navigator.hardwareConcurrency', 28, 'Navigat….hardwareConcurrency'],
    ['WebGLRenderingContext.getSupportedExtensions', 30, 'WebGLR….getSupportedExtensions'],
    ['CanvasRenderingContext2D.getImageData', 31, 'CanvasRend…ntext2D.getImageData'],
    ['Navigator.hardwareConcurrency', 22, 'Navigat…areConcurrency'],
  ])
    assert.equal(new ShortNames().of(name, letters), short);
  // No property: an address, a number of a version and a dot at the end.
  for (const name of [
    'cdn.example/a/long/way/to/the/file',
    'shop.example/assets/js/collect.min.js',
    'a text that ends here.',
  ])
    assert.equal(new ShortNames().of(name, 16).length, 16);
  const names = new ShortNames();
  const alike = ['HTMLDivElement', 'HTMLDetailsElement', 'HTMLDialogElement'].map((i) => names.of(`${i}.getBoundingClientRect`, 27)); // prettier-ignore
  assert.equal(new Set(alike).size, 3, alike.join());
});

test('another width begins anew', () => {
  const names = new ShortNames();
  names.of('registers[117]', 8);
  assert.equal(names.of('registers[117]', 14), 'registers[117]');
  assert.equal(names.of('registers[117]', 10).length, 10);
});

test('the width of columns is that of their tracks', () => {
  const of = (room, ...widths) => widthsOf(widths.map((width) => ({ width })), room); // prettier-ignore
  assert.deepEqual(of(336, '52px', undefined, 'minmax(0, 1fr)'), [52, 118, 118]);
  assert.deepEqual(of(224, 'minmax(0, 3fr)', 'minmax(0, 1fr)'), [141, 47]);
  assert.deepEqual(of(136, 'minmax(140px, 0.9fr)', '40px'), [140, 40]);
  assert.deepEqual(of(136, 'minmax(0, 30px)', 'minmax(0, 1.5fr)'), [30, 70]);
});
