import assert from 'node:assert/strict';
import test from 'node:test';
import { ownerOf } from '../src/owners.js';
import { partyOf } from '../src/parties.js';

test('a host is named by what it is known for, and otherwise only third party', () => {
  const page = 'https://www.theverge.com/news';
  const kinds = {
    'https://www.theverge.com/a.js': 'first',
    'https://platform.theverge.com/x': 'first',
    'https://api.permutive.app/v2': 'ads',
    'https://api.btloader.com/pv': 'ads',
    'https://fastlane.rubiconproject.com/a': 'ads',
    'https://www.gstatic.com/recaptcha/releases/x/recaptcha__en.js': 'challenge',
    'https://www.gstatic.com/images/logo.png': 'cdn',
    'https://www.google.com/recaptcha/api2/anchor': 'challenge',
    'https://www.google.com/search': 'third',
    'https://www.google-analytics.com/g/collect': 'analytics',
    'wss://unknown.example/socket': 'third',
    // recaptcha and all below it, but no other name that begins with it
    'https://www.google.com/recaptcha': 'challenge',
    'https://www.google.com/recaptchax': 'third',
    // Only whole names count, not the look of them.
    'https://notdoubleclick.net/': 'third',
    'https://doubleclick.net.evil.example/': 'third',
  };
  for (const [url, party] of Object.entries(kinds)) assert.equal(partyOf(url, page), party, url);
});

test('a challenge stays one on its own site and behind the address of another', () => {
  assert.equal(partyOf('https://shop.example/cdn-cgi/challenge-platform/h/b/x', 'https://shop.example/'), 'challenge');
  assert.equal(partyOf('https://hcaptcha.com/1/api.js', 'https://www.hcaptcha.com/'), 'challenge');
});

test('two sites under one public ending are not the same site', () => {
  assert.equal(partyOf('https://b.co.uk/', 'https://a.co.uk/'), 'third');
  assert.equal(partyOf('https://cdn.a.co.uk/', 'https://www.a.co.uk/'), 'first');
  assert.equal(partyOf('https://b.github.io/', 'https://a.github.io/'), 'third');
  // Customers of one company under a name it gives out, also where the list has `*.` or an exception.
  assert.equal(partyOf('https://b.s3.amazonaws.com/', 'https://a.s3.amazonaws.com/'), 'third');
  assert.equal(partyOf('https://b.onrender.com/', 'https://a.onrender.com/'), 'third');
  assert.equal(partyOf('https://cdn.a.onrender.com/', 'https://a.onrender.com/'), 'first');
  assert.equal(partyOf('https://x.b.ck/', 'https://x.a.ck/'), 'third');
  assert.equal(partyOf('https://a.www.ck/', 'https://www.ck/'), 'first');
  assert.equal(partyOf('http://127.0.0.2/', 'http://127.0.0.1/'), 'third');
  for (const url of ['', undefined, 'data:text/plain,x', 'blob:https://a.example/1'])
    assert.equal(partyOf(url), undefined);
});

// The browser does not count the port when it says what one site is, for cookies too.
test('the port of an address of numbers plays no part', () => {
  assert.equal(partyOf('http://10.0.0.1:8080/x', 'http://10.0.0.1/'), 'first');
  assert.equal(partyOf('http://10.0.0.1/x', 'http://10.0.0.1:81/'), 'first');
  assert.equal(partyOf('http://[::1]:8080/x', 'http://[::1]/'), 'first');
  assert.notEqual(partyOf('http://10.0.0.2/x', 'http://10.0.0.1/'), 'first');
});

test('two sites that end in a dot are not the same owner', () => {
  assert.equal(ownerOf('shop.example.com.'), 'example.com');
  assert.equal(ownerOf('Shop.Example.com'), 'example.com');
  assert.notEqual(ownerOf('a.one.com.'), ownerOf('a.other.com.'));
});
