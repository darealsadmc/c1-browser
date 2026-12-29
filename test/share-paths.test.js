// Addresses in a recording that is given away: what in a path belongs to one visitor.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { isOrdinaryPart, shareRecording, tellShared } from '../src/share.js';
import { shop } from './shop.js';

function shared(t, place) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-share-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const [from, to] = ['own.c1rec', 'shared.c1rec'].map((name) => path.join(dir, name));
  fs.writeFileSync(from, shop({ extra: (site, at) => site.request(at(1), `https://shop.example/${place}`) })); // prettier-ignore
  const told = tellShared(shareRecording([from], to)).join('\n');
  return { copy: fs.readFileSync(to, 'latin1'), told };
}

test('a long number, a UUID and an address of a mailbox are taken out', (t) => {
  for (const part of ['1234567', '6f9619ff-8b86-d011-b42d-00c04fc964ff', 'anna%40mail.test'])
    assert.ok(!shared(t, `of/${part}`).copy.includes(part), part);
});

for (const [what, place] of [
  ['the token of a reset link', 'reset/Ab3dE9fGh2'],
  ['an invitation', 'invite/kQzTr9xLmB7w'],
  ['a number in hex', 't/9f8a7c6b5d4e'],
  ['a long key without a digit', 'k/abcdefghijKLMNOPqrstuvwxyz'],
])
  test(`${what} is not in the copy`, (t) => {
    assert.ok(!shared(t, place).copy.includes(place.split('/')[1]));
  });

test('paths that stay are shown to the person who gives it away', (t) => {
  const { copy, told } = shared(t, 'users/anna-meier/profile');
  assert.ok(!copy.includes('anna-meier') || told.includes('anna-meier'));
});

test('words, versions and names of files stay, so that one can still see what was asked', (t) => {
  for (const place of [
    'cdn-cgi/challenge-platform/h/b/orchestrate/chl_api/v1',
    'npm/jquery-3.7.1.min.js',
    'api/getUserInfo',
    'blog/2026-12-29',
  ])
    assert.ok(shared(t, place).copy.includes(place), place);
});

test('the same part keeps one number, and one inside of a name is taken out too', (t) => {
  const token = 'Ab3dE9fGh2';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-share-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const [from, to] = ['own.c1rec', 'shared.c1rec'].map((name) => path.join(dir, name));
  const extra = (site, at) => {
    site.request(at(1), `https://shop.example/reset/${token}`);
    site.request(at(2), `https://shop.example/confirm/${token}`);
    site.request(at(3), 'https://shop.example/reset/Zz9yX8wVu7');
    site.add('ScriptSeen', {
      script: 99,
      url: 'https://shop.example/lib.js',
      name: `at https://shop.example/invite/Qq1wE2rT3y`,
    });
  };
  fs.writeFileSync(from, shop({ extra }));
  const { addresses } = shareRecording([from], to);
  const copy = fs.readFileSync(to, 'latin1');
  for (const part of [token, 'Zz9yX8wVu7', 'Qq1wE2rT3y']) assert.ok(!copy.includes(part), part);
  const numbers = ['reset', 'confirm'].map((word) =>
    addresses
      .find((a) => a.includes(`/${word}/`))
      ?.split('/')
      .at(-1),
  );
  assert.equal(numbers[0], numbers[1]);
  assert.equal(addresses.filter((a) => a.includes('/reset/')).length, 2);
});

for (const [what, part] of [
  ['the code of a meeting', 'sor-tbvf-oqy'],
  ['an invitation in groups of letters', 'VJHP-QNZV-PHZV'],
  ['a number in groups, like that of a card', '0856-4903-8089-1422'],
  ['a telephone number', '163-196-2341'],
])
  test(`${what} is not in the copy`, (t) => {
    assert.ok(!shared(t, `join/${part}`).copy.includes(part));
  });

test('random codes hardly ever stay, however they are written', () => {
  const [small, large, digits] = ['abcdefghijklmnopqrstuvwxyz', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', '0123456789'];
  let seed = 7;
  const next = (n) => (seed = (seed * 1103515245 + 12345) % 2 ** 31) % n;
  const code = (letters, ...groups) =>
    groups.map((size) => Array.from({ length: size }, () => letters[next(letters.length)]).join('')).join('-');
  const forms = {
    'a word of small letters': () => code(small, 10),
    'a short one': () => code(small, 6),
    'a meeting': () => code(small, 3, 4, 3),
    'two groups': () => code(small, 4, 4),
    'a serial number': () => code(large, 4, 4, 4),
    'all signs': () => code(small + large + digits, 8),
    'a card': () => code(digits, 4, 4, 4, 4),
    'the address of a computer': () => `${100 + next(156)}.${next(256)}.${next(256)}.${next(256)}`,
    'letters and digits by turns': () => Array.from({ length: 4 }, () => code(small, 1) + code(digits, 1)).join('-'),
    'a telephone number with dots': () => code(digits, 2, 2, 2, 2, 2).replaceAll('-', '.'),
  };
  for (const [name, make] of Object.entries(forms)) {
    const stay = Array.from({ length: 1000 }, make).filter(isOrdinaryPart);
    assert.ok(stay.length <= 10, `${name}: ${stay.length} of 1000, such as ${stay.slice(0, 5)}`);
  }
});

// A version has up to four numbers with dots, and so have these.
for (const [what, place] of [
  ['the address of a computer', 'log/203.0.113.77'],
  ['a telephone number with dots', 'call/06.12.34.56.78'],
  ['a long number with dots', 'pay/411.111.222.333'],
  ['a code of letters and digits by turns', 'join/r8-h6-a1-j8'],
])
  test(`${what} is not in the copy`, (t) => {
    assert.ok(!shared(t, place).copy.includes(place.split('/')[1]));
  });
