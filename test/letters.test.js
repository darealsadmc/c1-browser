// Letters that a server wrote in another way.
import assert from 'node:assert/strict';
import test from 'node:test';
import { NAMED, spelledOut } from '../src/letters.js';
import { bytesOf, readings } from '../src/spellings.js';

test('a letter by its name, its number and its digits', () => {
  assert.equal(spelledOut('&Uuml;&uuml;&szlig;&nbsp;&yuml;&euro;&amp;'), 'Üüß\u00a0ÿ€&');
  assert.equal(spelledOut('&#252;&#xFC;\\xfc\\u00FC\\u{1f600}'), 'üüüü😀');
  assert.equal(NAMED.size, 96 + 15);
});

test('the signs behind a backslash, one layer after the other', () => {
  assert.equal(spelledOut(String.raw`https:\/\/a.example\/x \"b\" \374 \n|`), 'https://a.example/x "b" ü \n|');
  assert.equal(spelledOut(String.raw`https:\\\/\\\/a`), String.raw`https:\/\/a`);
  assert.equal(spelledOut('&amp;uuml;'), '&uuml;');
});

test('what is no spelling stays, and a text without any is told', () => {
  assert.equal(spelledOut('a&b=1&foo; \\d 100%'), undefined);
  assert.equal(spelledOut('&foo;&uuml;&#99999999;'), '&foo;ü&#99999999;');
  assert.equal(spelledOut('&#1114112;'), undefined, 'behind the last letter there is');
});

test('hiding secrets reads the names of letters as well', () => {
  const all = [...readings('p=Gr&uuml;n-77aa')].map((view) => view.text);
  assert.ok(all.some((text) => text.includes(bytesOf('Grün-77aa'))));
});
