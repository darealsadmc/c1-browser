// The verbs for saved sessions, asked about the browser that is open now. Both must say the same.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import { desk } from './desk.js';
import { CANARY, outside, unknownFields } from './hostile.js';
import { OpenBrowser } from './open-browser.js';
import { AGENT, shop } from './shop.js';

// The same visit twice: in the open browser and as a saved session.
function both(t, options, visit) {
  const all = desk(t, options);
  const browser = new OpenBrowser(path.join(all.dir, 'data/profile'));
  const bytes = shop(visit);
  browser.write(bytes);
  return { ...all, id: all.save(all.file('shop.c1rec', bytes)) };
}
const live = { recording: 'live' };
const eventsBy = (answer) => new Map(answer.events.map((e) => [e.what, e.event]));

test('events, why, value and source say the same as for a saved session', async (t) => {
  const { call, id } = both(t);
  const [now, saved] = [await call('events', live), await call('events', { id })];
  assert.equal(now.total, saved.total);
  const [here, there] = [eventsBy(now), eventsBy(saved)];
  assert.deepEqual([...here.keys()].toSorted(), [...there.keys()].toSorted());
  for (const [what, event] of here) {
    const mine = await call('why', { ...live, event });
    const theirs = await call('why', { event: there.get(what) });
    // For requests the recording also has the step from the script to the network.
    assert.deepEqual(mine.because.slice(-theirs.because.length), theirs.because, what);
    if (!/^(read|called [A-Z])/.test(what)) continue;
    const { event: a, filter, ...value } = await call('value', { ...live, event });
    assert.match(filter, /last moment/, 'only an open page can keep something new');
    const { event: b, ...kept } = await call('value', { event: there.get(what) });
    assert.notEqual(a, undefined, b);
    assert.deepEqual(value, kept, what);
    const code = await call('source', { ...live, event });
    const same = await call('source', { event: there.get(what) });
    assert.deepEqual([code.before, code.here, code.where], [same.before, same.here, same.where]);
  }
});

test('the panel has the numbers of the events, opens its rows, and marks the words of the page', async (t) => {
  const { call } = both(t, { typed: true, mask: true }, { words: CANARY });
  const { total } = await call('events', { ...live, kind: 'take' });
  const { panel, told } = await call('show_site', {});
  assert.equal(panel.totals.reads, total);
  assert.equal(panel.live, true);
  assert.equal(
    panel.activity.find((l) => l.kind === 'take').counts.reduce((a, b) => a + b),
    total,
  );
  assert.ok(told.totals.events > 0);
  const answers = [panel, told];
  for (const { group, count } of panel.reads) {
    const { panel: opened } = await call('show_site', { row: 'reads', name: group });
    assert.equal(opened.lines.length, Math.min(count, 40), group);
    answers.push(opened);
  }
  const { host } = panel.hosts[0];
  const { panel: requests } = await call('show_site', { row: 'host', name: host.url });
  assert.ok(requests.lines.length > 0);
  for (const answer of [...answers, requests]) {
    assert.deepEqual(
      outside(answer).filter((s) => s.includes(CANARY)),
      [],
    );
    assert.deepEqual(unknownFields(answer), []);
  }
  await assert.rejects(call('show_site', { page: 99 }), /no page 99/);
});

test('overview, scripts and sensors take the open browser too', async (t) => {
  const { call, id } = both(t);
  const [now, saved] = [await call('overview', live), await call('overview', { id })];
  assert.equal(now.recording, 'live');
  assert.equal(now.pages[0].url, saved.pages[0].url);
  assert.deepEqual(Object.keys(now.pages[0].takes), Object.keys(saved.pages[0].takes));
  assert.deepEqual(now.scripts, saved.scripts);
  const { scripts } = await call('scripts', live);
  assert.equal(scripts[0].url, 'https://cdn.example/collect.js?nothing%20special');
  const code = await call('body', { ...live, script: scripts[0].script });
  assert.match(code.data, /^function look\(\)/);
  assert.deepEqual((await call('sensors', live)).pages, []);
});

test('a request with its headers, what it sent and what came back', async (t) => {
  const packed = zlib.gzipSync('{"hello":"packed"}');
  const extra = (site, at) => site.request(at(1), 'https://shop.example/packed', { answer: packed, packed: 'gzip' });
  const { call } = both(t, { mask: true }, { extra });
  const { events } = await call('events', { ...live, kind: 'send' });
  const eventOf = (part) => events.find((e) => e.what.includes(part)).event;
  const sent = eventOf('collect.example');
  const request = await call('request', { ...live, event: sent });
  assert.match(request.req_headers.cookie, /^<hidden/);
  assert.equal(request.req_headers['content-type'], 'text/plain');
  assert.match((await call('body', { ...live, event: sent, part: 'sent' })).data, /^\{"d":/);
  assert.equal((await call('body', { ...live, event: sent })).data, 'ok');
  assert.equal((await call('body', { ...live, event: eventOf('/packed') })).data, '{"hello":"packed"}');
  await assert.rejects(call('body', { ...live, event: 4000 }), /no event 4000/);
});

test('either a saved session or a recording, and never a guess which', async (t) => {
  const { call, id } = both(t);
  await assert.rejects(call('events', {}), /Missing recording: "live"/);
  await assert.rejects(call('events', { id, ...live }), /Give either id or recording/);
  await assert.rejects(call('request', live), /Give either id/);
  await assert.rejects(call('body', live), /Give an event or a script/);
  await assert.rejects(call('why', live), /Missing event/);
});

test('secrets stay masked, and words of the page inside their marks', async (t) => {
  const { call } = both(t, { typed: true, mask: true }, { words: CANARY });
  const { events } = await call('events', live);
  const answers = [await call('overview', live), await call('events', live), await call('scripts', live)];
  for (const { event, did } of events) {
    answers.push(await call('why', { ...live, event }));
    if (did === 'read' || did === 'called') answers.push(await call('value', { ...live, event }));
    if (did === 'read') answers.push(await call('source', { ...live, event }));
    if (did !== 'sent a request') continue;
    answers.push(await call('request', { ...live, event }), await call('body', { ...live, event }));
  }
  answers.push(await call('body', { ...live, script: 1 }));
  assert.ok(JSON.stringify(answers).includes(AGENT));
  assert.ok(JSON.stringify(answers).includes(CANARY));
  for (const a of answers) {
    assert.deepEqual(
      outside(a).filter((s) => s.includes(CANARY)),
      [],
    );
    assert.deepEqual(unknownFields(a), []);
  }
  const cookie = events.find((e) => e.did === 'cookie set').event;
  const value = await call('value', { ...live, event: cookie });
  assert.match(JSON.stringify(value), /<hidden: \d+ char/);
});
