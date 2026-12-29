// A site as a person types it into "Hidden sites" has to hide that site.
import assert from 'node:assert/strict';
import test from 'node:test';
import { covers, siteInside } from '../src/sites.js';
import { pageModule } from './page-files.js';

const { siteName } = await pageModule('agents.js');
const hides = (typed, url) => {
  const site = siteName(typed);
  return site ? covers([site], siteInside(url)) : 'not taken';
};

test('a site in other spellings is hidden', () => {
  for (const typed of ['bank.example', ' BANK.example/ ', 'https://bank.example', 'bank.example.', 'bank.example:443'])
    assert.equal(hides(typed, 'https://bank.example/'), true, typed);
  assert.equal(hides('bänk.example', 'https://bänk.example/'), true);
});

test('a site with a dot in front is hidden, or not taken', () => {
  assert.ok(hides('.bank.example', 'https://a.bank.example/'));
  assert.ok(hides('.bank.example', 'https://bank.example/'));
});
