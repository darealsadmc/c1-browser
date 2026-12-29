// The follow command on made-up recordings, without a browser.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { desk } from './desk.js';
import { CANARY, outside, unknownFields } from './hostile.js';
import { AGENT, HOME, shop, Site, STARTED } from './shop.js';
import { inParts } from './write-recording.js';

const DAY = 86_400_000;

test('a recording file says which readings left, and where each of them went', async (t) => {
  const { call, file } = desk(t);
  const recording = file('shop.c1rec', shop());
  const all = await call('follow', { recording });
  assert.deepEqual(all.gaps, []);
  assert.equal(all.pages[0].url, HOME);
  const [host] = all.pages[0].went_to.items;
  assert.equal(host.host, 'collect.example');
  assert.deepEqual(host.readings.toSorted(), ['HTMLCanvasElement.toDataURL', 'Navigator.userAgent', 'Screen.width']);

  const request = await call('follow', { recording, event: host.events[0] });
  assert.deepEqual(
    request.holds.items.map((h) => [h.field, h.how, h.sure]),
    [
      ['address res', 'inside a longer text', false],
      ['body d (base64).ua', 'as it is', true],
      ['body d (base64).w', 'as it is', false],
      ['body d (base64).img', 'as MD5', true],
    ],
  );
  assert.equal(request.packed.sure, true);
  assert.deepEqual(
    request.packed.steps.map((s) => s.what),
    ['JSON.stringify'],
  );
  assert.equal(request.packed.state, 'packed');
  assert.deepEqual(request.packed.opened, [{ field: 'd', layers: ['base64', 'JSON'] }]);
  assert.deepEqual(request.packed.fields.map((f) => [f.field, f.sure, f.missing]), [['d', true, undefined]]); // prettier-ignore
  const canvas = request.holds.items.find((h) => h.how === 'as MD5').event;
  const reading = await call('follow', { recording, event: canvas });
  assert.match(reading.reading.who, /^draw https:\/\/cdn\.example/);
  assert.ok(reading.went_into.items.some((i) => i.event === host.events[0]));
});

test('a saved session answers with the event numbers of the other commands', async (t) => {
  const { call, file, save } = desk(t);
  save(file('other.c1rec', shop())); // So that event numbers do not begin at 1
  const id = save(file('shop.c1rec', shop()));
  const recording = String(id);
  const { events } = await call('events', { id, kind: 'send', text: 'collect.example' });
  const found = await call('follow', { recording, event: events[0].event });
  assert.equal(found.instance, id);
  const agent = found.holds.items.find((h) => h.field.endsWith('.ua')).event;
  assert.equal((await call('value', { event: agent })).value, AGENT, 'an imported session keeps its exact values');
  assert.match((await call('why', { event: agent })).what, /Navigator\.userAgent/);
  await assert.rejects(call('follow', { recording, event: 1 }), /has no event 1/);
});

test('a recording in parts is one recording', async (t) => {
  const { call, dir, file, save } = desk(t);
  const parts = inParts(shop(), 3).map((bytes, n) => file(`rec/c1-20270115-080000-000-0000${n + 1}.c1rec`, bytes));
  assert.ok(parts.length > 1);
  const folder = await call('follow', { recording: path.join(dir, 'rec') });
  assert.equal(folder.pages[0].went_to.items[0].readings.length, 3);
  const id = save(parts);
  for (const p of parts) fs.rmSync(p);
  const saved = await call('follow', { recording: String(id) });
  assert.deepEqual(saved.pages[0].went_to.items[0].readings, folder.pages[0].went_to.items[0].readings);
  const [agent] = (await call('events', { id, text: 'userAgent' })).events;
  assert.equal((await call('value', { event: agent.event })).value, AGENT);
});

test('what is new since the last visit comes from the recording before', async (t) => {
  const { call, file, save } = desk(t);
  const visit = (day, extra) => {
    const site = new Site(`${HOME}?day=${day}`, { started: STARTED + day * DAY });
    const at = site.script('https://cdn.example/a.js', day ? 'new text' : 'old text');
    site.read(at(1), 'Screen', 'get width', 1920);
    extra?.(site, at);
    return file(`${day}.c1rec`, site.end());
  };
  const first = save(visit(0));
  const second = visit(1, (site, at) => site.read(at(1), 'Navigator', 'get platform', 'Win32'));
  const change = (await call('follow', { recording: second })).pages[0].since_last_visit;
  assert.equal(change.instance, first);
  assert.equal(change.same, false);
  assert.deepEqual(change.readings, { added: ['Navigator.platform'], gone: [] });
  assert.deepEqual(change.scripts.changed, ['cdn.example/a.js']);
  assert.equal(new Date(change.since).getTime() - STARTED < 1000, true);
  const same = await call('follow', { recording: second, against: second });
  assert.equal(same.pages[0].since_last_visit.same, true);
  const none = await call('follow', { recording: String(first) });
  assert.match(none.pages[0].since_last_visit.note, /No earlier recording/);
});

test('what is missing is said', async (t) => {
  const { call, file, store } = desk(t);
  const site = new Site();
  const at = site.script('https://cdn.example/a.js', 'x');
  site.read(at(1), 'Navigator', 'get userAgent', AGENT);
  const whole = file('cut.c1rec', site.end().subarray(0, -10));
  assert.match(JSON.stringify((await call('follow', { recording: whole })).gaps), /ends inside a record/);
  const capture = store.insert('instances', { url: HOME, started: '2027-01-01T00:00:00Z', ended: 'x', config: '{}' });
  await assert.rejects(call('follow', { recording: String(capture) }), /no recording of the engine/);
  await assert.rejects(call('follow', { recording: '\\\\other\\share\\a.c1rec' }), /must be on this computer/);
  await assert.rejects(call('follow', { recording: file('a.txt', 'secret words of a file') }), (e) => {
    assert.match(e.message, /Not a C1 recording/);
    return !e.message.includes('secret');
  });
});

test('how each field is packed, or that it is too short to tell, is not marked as the words of a page', async (t) => {
  const { call, file } = desk(t, { typed: true });
  const site = new Site(HOME);
  const line = site.script('https://shop.example/a.js', 'function send(){}');
  const inside = Buffer.from('{"page":"the checkout of this shop"}').toString('base64');
  const body = JSON.stringify({ d: inside, token: 'a8f3kdQ2', id: createHash('sha1').update('a').digest('hex') });
  site.request(line(1), 'https://collect.example/x', { method: 'POST', body });
  const recording = file('a.c1rec', site.end());
  const { packed } = await call('follow', { recording, event: 1 });
  assert.equal(packed.state, 'packed');
  assert.deepEqual(packed.opened[0].layers, ['base64', 'JSON']);
  const said = packed.undecided.items.map((f) => f.found);
  assert.deepEqual(said, ['too short to tell', '40 hex digits, as long as a SHA-1 digest']);
  assert.deepEqual(unknownFields(packed), []);
});

test('a reading that left through a data channel is found when the recording is over', async (t) => {
  const { call, file } = desk(t);
  const site = new Site(HOME);
  const line = site.script('https://shop.example/a.js', 'function send(){}');
  site.read(line(1), 'Navigator', 'get userAgent', AGENT);
  const value = Buffer.from(JSON.stringify({ agent: AGENT }));
  site.add('PeerData', { channel: 1, name: 'chat', type: 2, flags: 1, value, total: value.length, stack: line(1) });
  const recording = file('a.c1rec', site.end());
  const { events } = await call('events', { recording, kind: 'send' });
  const found = await call('follow', { recording, event: events[0].event });
  assert.deepEqual(found.holds.items.map((h) => [h.field, h.sure]), [['message agent', true]]); // prettier-ignore
  assert.match(found.missing, /which calls packed each one is not looked for/);
});

test('words of the page stay inside their marks', async (t) => {
  const { call, file } = desk(t, { typed: true });
  const recording = file('shop.c1rec', shop({ words: CANARY }));
  const answers = [await call('follow', { recording }), await call('follow', { recording, against: recording })];
  for (let event = 1; event <= 10; event++) answers.push(await call('follow', { recording, event }));
  assert.ok(answers.filter((a) => JSON.stringify(a).includes(CANARY)).length > 5);
  for (const a of answers) {
    assert.deepEqual(
      outside(a).filter((s) => s.includes(CANARY)),
      [],
    );
    assert.deepEqual(unknownFields(a), []);
  }
});
