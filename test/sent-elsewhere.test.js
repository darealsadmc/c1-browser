// What a page sends beside the fields of its requests: messages through a WebSocket, headers that carry a name the
// browser uses too, and cookies. "No field became different" may not be said when they are other ones or when nobody
// looked at them.
import assert from 'node:assert/strict';
import test from 'node:test';
import { judge, notCompared, outcome } from '../src/experiment.js';
import { sentIn } from '../src/sent-fields.js';
import { Store } from '../src/store.js';
import { render } from '../src/untrusted.js';

const PAGE = 'https://t.example/a';
const LOST = Symbol('a body that was not recorded');
function visits(t) {
  const store = Store.temporary();
  t.after(() => store.remove());
  return ({ message, headers = {}, cookies, body: text = '{"steady":"x"}' }) => {
    const about = { url: PAGE, started: '1', ended: '2', config: '{}' };
    const instance = store.insert('instances', { ...about, ...(cookies && { cookies: JSON.stringify(cookies) }) });
    const req_headers = JSON.stringify(headers);
    const body = text === LOST ? null : store.put(Buffer.from(text));
    if (!body) store.insert('gaps', { instance, what: 'request-body', detail: 'No post data available' });
    store.insert('requests', {
      instance,
      target: 't',
      url: PAGE,
      method: 'POST',
      type: 'Fetch',
      status: 200,
      req_headers,
      req_body: body,
    });
    if (message)
      store.insert('frames', {
        instance,
        url: 'wss://t.example/s',
        direction: 'sent',
        opcode: 1,
        body: store.put(Buffer.from(message)),
      });
    return sentIn(store, instance);
  };
}
const claimSame = (visit, was, now) => judge([visit(was), visit(was)], visit(now), { expect: 'same' }).result;

test('two equal visits are the same', (t) => assert.equal(claimSame(visits(t), {}, {}), 'pass'));

test('another message through a WebSocket is not called the same', (t) =>
  assert.notEqual(claimSame(visits(t), { message: 'width 1920' }, { message: 'width 1280' }), 'pass'));

test('messages that a replay never sent are not called the same', (t) =>
  assert.notEqual(claimSame(visits(t), { message: 'width 1920' }, {}), 'pass'));

for (const name of ['Accept', 'Range', 'Cache-Control', 'Accept-Language', 'Proxy-Sig'])
  test(`another ${name} of the page is not called the same`, (t) => {
    const withHeader = (value) => ({ headers: { [name]: value } });
    assert.notEqual(claimSame(visits(t), withHeader('k=1'), withHeader('k=2')), 'pass');
  });

// Such as a page that asks for a part of a file only on a small screen.
test('a header that the page only sets in the changed run is told', (t) => {
  const visit = visits(t);
  const wire = { headers: { Accept: '*/*' } };
  for (const name of ['Range', 'Accept']) {
    const found = judge([visit(wire), visit({})], visit({ headers: { [name]: 'x' } }), { expect: 'same' });
    assert.deepEqual(found.changed, [`POST ${PAGE}#1 header.${name.toLowerCase()}`]);
  }
});

const asRun = (sent) => ({ sent, asked: new Map(), report: {} });
test('messages of the recording that no replay sent are counted and leave the answer open', (t) => {
  const visit = visits(t);
  const [recorded, plain] = [visit({ message: '{"width":1920}' }), visit({})];
  for (const expect of ['same', 'changes']) {
    const { result, why, missed } = judge([recorded, plain], visit({}), { expect });
    assert.equal(result, 'undecided');
    assert.match(why, /sent 1 message through a connection that a replay does not open/);
    assert.deepEqual(missed, { messages: 1, connections: ['WebSocket wss://t.example/s'], bodies: [] });
  }
  const text = { expect: 'lacks', text: '1920' };
  assert.equal(judge([recorded, plain], visit({}), text).result, 'undecided');
  // A claim about something else is still decided, and so is one that a request answers.
  assert.equal(judge([recorded, plain], visit({}), { expect: 'same', where: 'steady' }).result, 'pass');
  const other = visit({ headers: { 'X-Sig': '1' } });
  assert.equal(judge([recorded, plain], other, { expect: 'changes' }).result, 'pass');
  const { changed, added, gone, missed } = outcome(recorded, asRun(plain), asRun(visit({})));
  assert.deepEqual([changed, added, gone, missed.messages], [[], [], [], 1]);
});

test('a message is told by its place and its field once a replay sends it', (t) => {
  const visit = visits(t);
  const before = [visit({ message: '{"width":1}' }), visit({ message: '{"width":1}' })];
  const { changed, missed } = judge(before, visit({ message: '{"width":2}' }), { expect: 'same' });
  assert.deepEqual(changed, ['WebSocket wss://t.example/s message#1 data(json).width']);
  assert.equal(missed.messages, 0);
});

test('a cookie that a script wrote is told, one of the server is not', (t) => {
  const visit = visits(t);
  const cookies = (value) => [
    { name: 'w', value, domain: 't.example', path: '/', httpOnly: false },
    { name: 'sid', value, domain: 't.example', path: '/', httpOnly: true },
  ];
  // A watched session has no list of cookies, which is no difference.
  for (const recorded of [{ cookies: cookies('1') }, {}]) {
    const before = [visit(recorded), visit({ cookies: cookies('1') })];
    const { result, changed } = judge(before, visit({ cookies: cookies('2') }), { expect: 'same' });
    assert.deepEqual([result, changed], ['fail', ['(cookie) t.example/ w']]);
    assert.equal(judge(before, visit({ cookies: cookies('1') }), { expect: 'same' }).result, 'pass');
  }
});

test('the names of our own fields are not taken for names of the page', () => {
  const missed = { messages: 2, connections: ['WebSocket wss://t.example/s'], bodies: ['POST https://t.example/a#1'] };
  const { not_compared: told } = render(notCompared(missed), true);
  assert.equal(told.messages, 2);
  assert.equal(told.connections.items[0].name, 'WebSocket wss://t.example/s');
  assert.equal(told.requests.items[0].name, 'POST https://t.example/a#1');
});

for (const [name, was, plain, now] of [
  ['the recorded visit', { body: LOST }, { body: '{"w":1}' }, { body: '{"w":2}' }],
  ['the run with the change', { body: '{"w":1}' }, { body: '{"w":1}' }, { body: LOST }],
])
  test(`a body that ${name} lost is neither the same nor another one`, (t) => {
    const visit = visits(t);
    const runs = [visit(was), visit(plain)];
    const changed = visit(now);
    const { result, why, changed: fields = [], missed } = judge(runs, changed, { expect: 'same' });
    assert.deepEqual([result, fields, missed.bodies], ['undecided', [], [`POST ${PAGE}#1`]]);
    assert.match(why, /the body of 1 request was not recorded/);
    const run = (sent) => ({ sent, asked: new Map(), report: {} });
    const out = outcome(runs[0], run(runs[1]), run(changed));
    assert.deepEqual([out.changed, out.added, out.gone, out.moves], [[], [], [], []]);
  });

test('a change that shows elsewhere counts although a body was lost', (t) => {
  const visit = visits(t);
  const sent = (value, body) => visit({ headers: { 'x-w': value }, body });
  const { result, changed } = judge([sent('1', LOST), sent('1')], sent('2'), { expect: 'changes' });
  assert.deepEqual([result, changed], ['pass', [`POST ${PAGE}#1 header.x-w`]]);
});
