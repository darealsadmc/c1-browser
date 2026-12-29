// The columns Holds, Content-Type and Server of the Requests view.
import assert from 'node:assert/strict';
import test from 'node:test';
import { pageModule } from './page-files.js';

const { answerFacts } = await pageModule('answer-facts.js');

test('the list of requests gets the two headers that have a column, and what the answer holds', () => {
  const headers = [
    ['content-type', 'text/html; charset=utf-8'],
    ['Server', 'nginx'],
    ['set-cookie', 'a=1'],
  ];
  assert.deepEqual(answerFacts({ headers, type: 'fetch' }), {
    holds: 'page',
    mime: 'text/html; charset=utf-8',
    server: 'nginx',
  });
});
test('without headers the kind is what the page asked for, and a long header is cut', () => {
  assert.deepEqual(answerFacts({ type: 'image' }), { holds: 'image', mime: undefined, server: undefined });
  assert.equal(answerFacts({ headers: [['Server', 'x'.repeat(5000)]] }).server.length, 200);
});
