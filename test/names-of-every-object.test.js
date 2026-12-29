// A payload can have a field with a name that every object of JavaScript has.
import assert from 'node:assert/strict';
import test from 'node:test';
import { judged, rulesOf } from '../src/code-check.js';

const lost = (field) => {
  const kept = JSON.parse(`{"${field}":1,"other":1}`);
  const answer = { value: '{"other":1}' };
  return judged('x'.repeat(50), { first: answer, again: answer }, rulesOf([kept, kept]))?.field;
};
test('a lost field is told', () => assert.equal(lost('width'), 'width'));
for (const field of ['constructor', '__proto__', 'toString'])
  test(`also when it is called ${field}`, () => assert.equal(lost(field), field));
