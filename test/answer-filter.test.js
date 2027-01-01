// The buttons of Network for what came back, and the words of the filter that they write.
import assert from 'node:assert/strict';
import test from 'node:test';
import { failuresIn, failuresSaid } from '../src/counts.js';
import { pageModule } from './page-files.js';

const { answerChoices, withoutAnswer } = await pageModule('answer-filter.js');
const { filterOf, termsOf } = await pageModule('filter.js');
const { queryOf, rowsOf } = await pageModule('filter-rows.js');
const { answerFacts } = await pageModule('answer-facts.js');

const ends = [
  { status: 200 },
  { status: 304 },
  { status: 401 },
  { status: 403, error: 'net::ERR_FAILED' },
  { status: 500 },
  { error: 'net::ERR_CONNECTION_REFUSED' },
  {},
  { status: null, error: 'net error -202' },
];
const requests = ends.map((end, id) => ({
  id,
  kind: 'send',
  method: 'GET',
  url: `https://shop.example/${id}`,
  ...end,
}));
const cookie = { id: 99, kind: 'store', name: 'a', domain: 'shop.example' };
const ids = (query) => [...requests, cookie].filter((i) => filterOf(query)(i)).map((i) => i.id);

test('a request is found by its code, by a list of codes, and by having none', () => {
  for (const [query, expected] of Object.entries({
    'status:403': [3],
    'status:4xx': [2, 3],
    'status:401,5xx': [2, 4],
    'status:none': [5, 6, 7],
    '-status:none kind:send': [0, 1, 2, 3, 4],
    'error:*': [3, 5, 7],
    'status:4xx error:*': [3],
    'error:-2': [3],
    'error:-20': [],
    'error:-202': [7],
    'error:ERR_CERT': [7],
    'error:failed': [3],
  }))
    assert.deepEqual(ids(query), expected, query);
  assert.match(termsOf('status:401,x')[0].problem, /takes a number/);
});

test('a button writes its word into the filter and leaves the rest of it', () => {
  const press = (query, title) => answerChoices(requests, query).find(([name]) => name === title)[2];
  assert.deepEqual(
    answerChoices(requests, 'host:shop').map(([title, isOn, , n]) => [title, isOn, n]),
    [['2xx', false, 1], ['3xx', false, 1], ['4xx', false, 2], ['5xx', false, 1], ['Net error', false, 3], ['No answer', false, 3]], // prettier-ignore
  );
  assert.equal(press('host:shop "a b"', '4xx'), 'host:shop "a b" status:4xx');
  assert.equal(press('status:4xx host:shop', '5xx'), 'host:shop status:5xx');
  assert.equal(press('host:shop error:*', 'Net error'), 'host:shop', 'a second press takes it away');
  assert.equal(press('', 'No answer'), 'status:none');
  assert.equal(withoutAnswer('status:403  x'), 'status:403  x', 'what is no button stays as it was written');
  const none = answerChoices([], 'status:5xx');
  assert.deepEqual(none, [['5xx', true, '', 0]], 'the chosen one stays, or nobody could take it away');
});

test('the rows of the filter panel keep the words of the buttons', () => {
  for (const query of ['status:4xx', 'status:401,5xx', 'status:none', 'error:*', '-error:*', 'error:-27'])
    assert.equal(queryOf(rowsOf(query)), query);
});

test('codes and errors are counted apart, and all of them once', () => {
  assert.deepEqual(failuresIn(requests), { client: 2, server: 1, net: 3 });
  const said = { failed: 5, answers_4xx: 2, answers_5xx: 1, net_errors: 3 };
  assert.deepEqual(failuresSaid(requests, 'failed'), said);
  assert.deepEqual(failuresSaid([{ status: 200 }], 'failed'), {});
});

test('beside an error stand the headers of a cross-origin request, and nothing of a reason', () => {
  const asked = (site) => [['Sec-Fetch-Mode', 'cors'], ['Sec-Fetch-Site', site]]; // prettier-ignore
  const beside = (site, more) => answerFacts({ status: 403, error: 'net::ERR_FAILED', headers: [], sentHeaders: asked(site), ...more }).beside; // prettier-ignore
  const words = 'sec-fetch-mode: cors, sec-fetch-site: cross-site;';
  assert.equal(beside('cross-site'), `${words} no access-control-allow-origin`);
  const headers = [['Access-Control-Allow-Origin', '*']];
  assert.equal(beside('cross-site', { headers }), `${words} access-control-allow-origin: *`);
  assert.equal(beside('same-origin'), undefined);
  assert.equal(beside('cross-site', { error: undefined }), undefined);
  assert.equal(beside('cross-site', { status: undefined }), undefined);
});
