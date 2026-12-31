// A data channel can carry more messages than are kept. What was read is found in every one, and what is missing is
// said.
import assert from 'node:assert/strict';
import test from 'node:test';
import { aroundTheGap, endsOf } from '../interface/frames.js';
import { Session } from '../src/session.js';
import { desk } from './desk.js';
import { CANARY, outside, unknownFields } from './hostile.js';
import { Site } from './shop.js';

const AGENT = 'Agent-of-the-page/91.7';
const HEIGHT = 'height-is-1080-of-this';

function talk(site, line, text, more = {}) {
  const value = Buffer.from(text);
  site.add('PeerData', { channel: 1, name: 'chat', type: 2, flags: 1, value, total: value.length, stack: line(2), ...more }); // prettier-ignore
}
// `texts`: what was sent, in order. A function in it does something else to the page.
function channel(texts) {
  const site = new Site();
  const line = site.script('https://a.example/a.js', 'function f(){}\nfunction g(){}');
  site.read(line(1), 'Navigator', 'get userAgent', AGENT);
  for (const text of texts) {
    site.wait(1);
    if (typeof text === 'function') text(site, line);
    else talk(site, line, text);
  }
  return site;
}
const pings = (n, from = 0) => Array.from({ length: n }, (_, i) => `ping ${from + i}`);

async function asked(t, site) {
  const { call, file } = desk(t);
  const recording = file('a.c1rec', site.end());
  const { event } = (await call('events', { recording, kind: 'send' })).events[0];
  return { call, recording, event, followed: await call('follow', { recording, event }) };
}

test('a reading in a message that made room is found, with the number of the message', async (t) => {
  const texts = [...pings(3000), JSON.stringify({ deep: { ua: AGENT } }), ...pings(3000)];
  const { call, recording, event, followed } = await asked(t, channel(texts));
  assert.deepEqual(followed.holds.items.map((h) => [h.field, h.message]), [['message deep.ua', 3001]]); // prettier-ignore
  assert.match(followed.missing, /4001 messages .* had to make room/);
  assert.match(JSON.stringify(followed.gaps), /4001 messages/);
  const reading = (await call('events', { recording, kind: 'take' })).events[0].event;
  assert.equal((await call('follow', { recording, event: reading })).went_into.total, 1);

  const { messages } = await call('request', { recording, event });
  assert.deepEqual([messages.total, messages.items.length, messages.left_out], [6001, 50, 5951]);
  const found = await call('find', { recording, text: 'ping 1500' });
  assert.match(JSON.stringify(found.not_searched), /4001 messages .* no longer in memory/);
});

test('a reading that came after the first message is found in a later one, also while the page is open', async () => {
  const read = (site, line) => site.read(line(1), 'Screen', 'get height', HEIGHT);
  const session = new Session();
  session.feed(channel(['hello', read, `now ${HEIGHT}`]).written);
  const { id } = session.items.find((i) => i.kind === 'send');
  assert.deepEqual((await session.readingsIn(id)).map((h) => h.name), ['Screen.height']); // prettier-ignore
});

test('what a page knew only later is not said to be in an earlier message', async (t) => {
  const read = (site, line) => site.read(line(1), 'Screen', 'get height', HEIGHT);
  const { followed } = await asked(t, channel([`before ${HEIGHT}`, read, 'after']));
  assert.equal(followed.holds.total, 0);
});

test('messages of which only the first part was recorded are said to be cut', async (t) => {
  const cut = (site, line) => talk(site, line, 'begin', { total: 9000 });
  const { call, recording, followed } = await asked(t, channel(['a', cut]));
  assert.match(followed.missing, /first part was recorded of 1 message/);
  const found = await call('find', { recording, text: 'nowhere at all' });
  assert.match(JSON.stringify(found.not_searched), /1 messages of data channels of which only the first part/);
});

test('a hundred thousand messages take no more than a moment', async () => {
  const session = new Session();
  const bytes = channel([AGENT, ...pings(100_000)]).end();
  const begun = performance.now();
  session.feed(bytes);
  session.end();
  const { id } = session.items.find((i) => i.kind === 'send');
  assert.equal((await session.readingsIn(id)).length, 1);
  assert.equal(session.bodies.get(id).messages.length, 2000);
  assert.ok(performance.now() - begun < 20_000, `${Math.round(performance.now() - begun)} ms`);
});

test('for a model what the messages say is marked', async (t) => {
  const { call, file } = desk(t, { typed: true, mask: true });
  const recording = file('a.c1rec', channel([`${CANARY} ${AGENT}`, ...pings(2100)]).end());
  const { event } = (await call('events', { recording, kind: 'send' })).events[0];
  const answer = await call('follow', { recording, event });
  assert.deepEqual([outside(answer).filter((s) => s.includes(CANARY)), unknownFields(answer)], [[], []]);
});

test('the page shows the first and the newest messages, and how many are between them', () => {
  const all = Array.from({ length: 2000 }, (_, i) => i);
  const { first, last, left } = aroundTheGap(endsOf(all), 6001);
  assert.deepEqual([first.length, first[0], first.at(-1)], [100, 0, 99]);
  assert.deepEqual([last.length, last[0], last.at(-1), left], [100, 1900, 1999, 5801]);
  assert.deepEqual(aroundTheGap([1, 2], 2), { first: [1, 2], last: [], left: 0 });
  assert.deepEqual(endsOf([1, 2]), [1, 2]);
});
