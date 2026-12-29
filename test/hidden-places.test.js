// Whose a frame is: of its own site and of every page around it, whichever process told first.
import assert from 'node:assert/strict';
import test from 'node:test';
import { HiddenPlaces, NOBODY_KNOWN, RealmPlaces } from '../src/hidden-places.js';

const [SHOP, VAULT] = ['https://shop.example', 'https://vault.example'];
const page = (site, frame = 'F1') => ({ url: `${site}/`, origin: site, frame, top: frame, path: '0' });
const frame = (site, path = '0/1', name = 'F2') => ({ url: `${site}/w`, origin: site, frame: name, top: 'F1', path });
const placesOf = (...records) => {
  const places = new RealmPlaces();
  for (const [process, realm, time] of records) places.add(process, realm, time);
  return (realm) => places.of(realm).toSorted();
};

test('a frame of a shown site in a hidden page is of the hidden one too, in both orders of the records', () => {
  const [around, inner] = [page(VAULT), frame(SHOP)];
  for (const records of [
    [
      [1, around, 5],
      [2, inner, 9],
    ],
    [
      [2, inner, 9],
      [1, around, 5],
    ],
  ]) {
    // prettier-ignore
    const of = placesOf(...records);
    assert.deepEqual(of(inner), ['shop.example', 'vault.example']);
    assert.deepEqual(of(around), ['vault.example'], 'and not the other way round');
  }
});

test('the page counts that was there when the frame began', () => {
  const [first, second] = [page(VAULT), page(SHOP)];
  const [before, after] = [frame('https://a.example'), frame('https://b.example', '0/1', 'F3')];
  const of = placesOf([1, first, 1], [2, before, 2], [1, second, 3], [2, after, 4]);
  assert.deepEqual(of(before), ['a.example', 'vault.example']);
  assert.deepEqual(of(after), ['b.example', 'shop.example']);
});

test('a frame in a frame is of all sites in the page, because its path does not say for certain which is around', () => {
  const [outer, vault, inner] = [page(SHOP), frame(VAULT), frame('https://ads.example', '0/1/1', 'F3')];
  const beside = frame('https://b.example', '0/2', 'F4');
  const of = placesOf([1, outer], [2, vault], [3, inner], [4, beside]);
  assert.ok(of(inner).includes('vault.example'));
  assert.deepEqual(of(beside), ['b.example', 'shop.example']);
});

test('nobody knows what is around a frame whose page was never seen', () => {
  const inner = frame(SHOP);
  assert.deepEqual(placesOf([2, inner])(inner), ['shop.example', NOBODY_KNOWN]);
  const places = new HiddenPlaces(['bank.example']);
  places.add(2, inner);
  assert.equal(places.isOut(inner), true);
  places.add(1, page(SHOP));
  assert.equal(places.isOut(inner), false, 'its page came later');
});

test('an empty document is around nothing yet, and pages count by their time, however late they are told', () => {
  const blank = { url: 'about:blank', origin: 'null', frame: 'F1', top: 'F1', path: '0' };
  const inner = frame(SHOP);
  assert.deepEqual(placesOf([1, blank, 1], [2, inner, 9])(inner), ['shop.example', NOBODY_KNOWN]);
  const places = new RealmPlaces();
  places.add(1, blank, 1);
  places.add(2, inner, 9);
  assert.equal(places.unknown, 1);
  places.ahead(page('https://later.example'), 12);
  places.ahead(page(VAULT), 5);
  assert.deepEqual([places.of(inner).toSorted(), places.unknown], [['shop.example', 'vault.example'], 0]);
});
