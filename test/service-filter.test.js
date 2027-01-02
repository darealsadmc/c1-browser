// `text` of events takes the filters of the page, and both find the same events.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { PRIVATE } from '../src/hidden-places.js';
import { importRecording } from '../src/import.js';
import { openRecording } from '../src/opened.js';
import { Store } from '../src/store.js';
import { allow, askService } from './answer-pairs.js';
import { skip } from './built-service.js';
import { pages } from './made-up-pages.js';
import { pageModule } from './page-files.js';
import { Site, shop } from './shop.js';

const { filterOf } = await pageModule('filter.js');
const { contentOf } = await pageModule('request-kinds.js');

const QUERIES = [
  'kind:send', '-kind:send', 'kind:take op:get', 'op:call', 'op:recv', 'op:wasm', 'op:=cookie', 'api:user', 'api:navigator',
  'value:a', 'value:=5', 'args:png', 'fn:report', 'fn-is:report', 'fn-is:Report', 'func:cdn.example', 'func:=report',
  'script:1', 'script:collect', '-script:1', 'src:https', 'host:shop', 'host:=shop.example', '-host:shop.example', 'host-is:shop.example',
  'url:/session', 'url:https://', 'path:/session', 'path:=/', 'method:post', 'method-is:post', 'method-is:POST', 'cat:nav',
  'type:page', 'type:json,text', '-type:page kind:send', 'type:data', 'type:script', 'type:socket', 'worker:w', 'world:x',
  'status:200', 'status:2xx', 'status:4xx,5xx', 'status:none', '-status:none', 'status:>=300', 'error:*', '-error:*', 'error:-2',
  'error:-105', 'error:ERR_', 'error:name_not', 'up:>0', 'up:none', 'up:0', 'down:>10', 'down:<1k', 'down:none', 'took:>0', 'took:none', 'ms:>0',
  'ms:none', 'n:1', 'n:>1', 'pid:7', 'pid:none', 'id:3', 'id:<9', 't:>5', 't:<=5', 't:>0.1s', 'kind:send method:get status:2xx',
  'kind:take -api:user', 'host:\\=x', 'value:"a b"',
]; // prettier-ignore

function ids(items, started, query) {
  const fits = filterOf(query);
  return items.filter((i) => fits(i, started)).map((i) => i.id);
}
const sorted = (all) => all.toSorted((a, b) => a - b);

test('fields find the same events as in the page', { skip, timeout: 120000 }, (t) => {
  const store = Store.temporary();
  t.after(() => store.remove());
  allow(store, { redact: false });
  let found = 0;
  const wanted = new Set();
  for (const [n, bytes] of [
    shop({ words: 'a b' }),
    shop({ words: '=x' }),
    ...[1, 2, 3, 4].map((s) => pages(s)),
  ].entries()) {
    const recording = path.join(store.dir, `made-${n}.c1rec`);
    fs.writeFileSync(recording, bytes);
    const { session, started } = openRecording(store, recording, [PRIVATE]);
    const items = session.items.filter((i) => !i.own);
    for (const i of items) if (i.kind === 'send') i.holds = contentOf(i);
    const [{ result: whole }] = askService(store, [['events', { recording, limit: 1 }]]);
    assert.equal(whole.total, items.length);
    const told = askService(store, QUERIES.map((text) => ['events', { recording, text, limit: 500 }])); // prettier-ignore
    for (const [q, { result, error }] of told.entries()) {
      const expected = ids(items, started, QUERIES[q]);
      assert.equal(result?.total, expected.length, `${n} ${QUERIES[q]} ${error}`);
      if (expected.length <= 500) assert.deepEqual(sorted(result.events.map((e) => e.event)), sorted(expected), `${n} ${QUERIES[q]}`); // prettier-ignore
      if (expected.length) wanted.add(QUERIES[q]);
      found += expected.length;
    }
  }
  assert.ok(found > 5000 && wanted.size > QUERIES.length * 0.7, `${found} ${wanted.size} of ${QUERIES.length}: ${QUERIES.filter((q) => !wanted.has(q))}`); // prettier-ignore
});

const HTML = 'content-type: text/html; charset=utf-8\n';
function small() {
  const site = new Site();
  const at = site.script('https://cdn.example/a.js', 'function look() {}\nfunction report() {}');
  site.request(null, 'https://shop.example/', { got: HTML, answer: '<p>' });
  site.read(at(1), 'Navigator', 'get userAgent', 'Mozilla "x" one two');
  site.request(at(2), 'https://api.example/a%20b/c?q=1', { method: 'POST', body: '12345', status: 403 });
  site.request(at(2), 'https://api.example/gone', { status: 0, error: 2 });
  return site.end();
}
test('a saved session is filtered by what came back as well', { skip }, (t) => {
  const store = Store.temporary();
  t.after(() => store.remove());
  allow(store, { redact: false });
  const recording = path.join(store.dir, 'small.c1rec');
  fs.writeFileSync(recording, small());
  const id = importRecording(store, recording);
  const expected = [
    ['type:page', 1], ['status:4xx', 1], ['status:403 host:api.example', 1], ['error:-2', 1], ['error:ERR_FAILED', 1], ['path:/a%20b/c', 1],
    ['up:5', 1], ['fn:report', 2], ['fn:look -kind:send', 1], ['"one two"', 1], ['"\\\\\\"x"', 1], ['kind:take one two', 1], ['-kind:send', 1],
    ['/user.?agent/', 1], ['/^read/', 1], ['kind:send gone', 1], ['kind:send nothing', 0],
    ['/Shop|nothing/', 1], ['/AGENT.*ONE/', 1], ['/q=1\\b/', 1], ['/xyz?user/', 0],
  ]; // prettier-ignore
  const ask = (source) =>
    askService(
      store,
      expected.map(([text]) => ['events', { ...source, text }]),
    );
  for (const source of [{ id }, { recording }])
    for (const [n, { result, error }] of ask(source).entries())
      assert.equal(result?.total, expected[n][1], `${JSON.stringify(source)} ${expected[n][0]} ${error}`);
});
test('a word that is no filter is refused and says what to write', { skip }, (t) => {
  const store = Store.temporary();
  t.after(() => store.remove());
  allow(store, { redact: false });
  const recording = path.join(store.dir, 'small.c1rec');
  fs.writeFileSync(recording, small());
  const refused = [
    ['statsu:403', /^Invalid text: No row has statsu:. Did you mean status:\?/],
    ['hots:shop.example', /Did you mean host:\?/],
    ['colour:red', /No row has colour:. Known are op, kind/],
    ['status:x', /^Invalid text: status: takes a number/],
    ['/(/', /is no pattern/],
    ['party:first', /^Invalid text: party: Whose a server is/],
    ['mark:red', /only known in the C1 page/],
  ];
  const told = askService(store, refused.map(([text]) => ['events', { recording, text }])); // prettier-ignore
  for (const [n, { error }] of told.entries()) assert.match(error, refused[n][1]);
});
test('a filtered list goes on where it stopped', { skip }, (t) => {
  const store = Store.temporary();
  t.after(() => store.remove());
  allow(store, { redact: false });
  const recording = path.join(store.dir, 'made.c1rec');
  fs.writeFileSync(recording, pages(1));
  const ask = (more) => askService(store, [['events', { recording, text: 'kind:take -op:call', ...more }]])[0].result;
  const whole = ask({ limit: 500 });
  const first = ask({ limit: 2 });
  assert.ok(whole.total > 4 && first.total === whole.total);
  const second = ask({ limit: 2, after: Number(/^after: (\d+)$/.exec(first.more)[1]) });
  assert.deepEqual([...first.events, ...second.events], whole.events.slice(0, 4));
});
