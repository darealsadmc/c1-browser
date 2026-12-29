// Every value of a body has to be listed with the digits and the letters that were sent.
import assert from 'node:assert/strict';
import test from 'node:test';
import { decoded, leaves } from '../src/unwrap.js';

const TODO = { todo: 'Nested payload fields' };
const texts = (body) => leaves(body).map((leaf) => leaf.text);

test('a form keeps every value of a name that comes more than twice', TODO, () => {
  const found = texts('v=first&v=second&v=third&v=fourth');
  for (const text of ['first', 'second', 'third', 'fourth']) assert.ok(found.includes(text), text);
});

test('a form with parts keeps every value of a name that comes more than twice', TODO, () => {
  const part = (text) => `--B\r\nContent-Disposition: form-data; name="v"\r\n\r\n${text}\r\n`;
  const found = texts(`${['first', 'second', 'third'].map(part).join('')}--B--\r\n`);
  for (const text of ['first', 'second', 'third']) assert.ok(found.includes(text), text);
});

test('a form is opened when its first name has brackets', TODO, () => {
  const found = texts('ids[]=11&ids[]=22&user[name]=ann');
  for (const text of ['11', '22', 'ann']) assert.ok(found.includes(text), text);
});

test('a number keeps all its digits', TODO, () => {
  const body = '{"id":12345678901234567890,"next":9007199254740993}';
  assert.ok(texts(body).includes('12345678901234567890'));
  assert.ok(texts(body).includes('9007199254740993'));
  assert.match(JSON.stringify(decoded(body)), /12345678901234567890/);
});
