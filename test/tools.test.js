// The tools as somebody meets them who has never seen C1: one name for a recording, errors that say what to do next,
// and a list that can be read.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { shorter } from '../src/shorter.js';
import { explained, toolList } from '../src/tool-list.js';
import { desk } from './desk.js';
import { HOME, shop, Site } from './shop.js';

// Characters. The list goes into every conversation; it was 63,600 with every tool in it. Each tool has room of its
// own, so that a longer text of one does not take it from the others. A new tool goes behind `more` or `change`, where
// it costs its name; to list it by itself is a decision about the whole.
const LIST = 42_000;
const TOOL = 1600;
const LARGER = { vm: 3400 }; // Twelve views of one thing

test('the list is short, and no tool asks for a session under another name', (t) => {
  const { verbs } = desk(t);
  const { tools, behind } = toolList(verbs, { all: false });
  const size = JSON.stringify(tools).length;
  assert.ok(size < LIST, `${size} characters`);
  const sizes = tools.map((tool) => [tool.name, JSON.stringify(tool).length]);
  const tooLong = sizes.filter(([name, n]) => n > (LARGER[name] ?? TOOL));
  assert.deepEqual(tooLong, [], 'say it shorter, or leave it for the first call');
  const reachable = new Set([...tools.map((x) => x.name), ...Object.values(behind).flatMap(Object.keys)]);
  const missing = Object.keys(verbs).filter((name) => !reachable.has(name));
  assert.deepEqual(missing, ['instances'], 'recordings takes its place');
  for (const { name, inputSchema: s } of toolList(verbs, { all: true }).tools) {
    assert.doesNotMatch(s.properties.id?.description ?? '', /^Instance/, name);
    for (const need of s.required ?? []) assert.ok(s.properties[need], `${name} needs ${need}`);
  }
});

test('what changes something is never behind the tool that only reads', (t) => {
  const { verbs } = desk(t);
  const { tools, behind } = toolList(verbs, { all: false });
  for (const [name, verb] of Object.entries(behind.more)) assert.ok(!verb.acts, name);
  for (const name of ['tell', 'stop_at', 'continue', 'keep', 'replay', 'confirm']) assert.ok(behind.change[name], name);
  const hintOf = (name) => tools.find((x) => x.name === name).annotations;
  assert.equal(hintOf('more').readOnlyHint, true);
  assert.equal(hintOf('change').destructiveHint, true);
  assert.throws(() => explained(behind.more, { tool: 'tell', input: {} }), /No tool tell here; there are/);
  assert.deepEqual(explained(behind.more, { tool: 'listing' }).schema.required, ['recording']);
  assert.equal(explained(behind.more, { tool: 'listing', input: {} }), undefined, 'it is called');
});

test('a recording has one name, whatever kind it is', async (t) => {
  const { call, file, save } = desk(t, { typed: true });
  const path = file('visit.c1rec', shop());
  const id = save([path]);
  const { pages } = await call('overview', { recording: path });
  for (const recording of [id, String(id)])
    assert.equal((await call('overview', { recording })).pages.length, pages.length);
  const { events } = await call('events', { recording: String(id), kind: 'send' });
  assert.ok(events.length);
  for (const verb of ['why', 'request']) assert.ok(await call(verb, { recording: id, event: String(events[0].event) }));
  assert.ok((await call('follow', { id, event: events[0].event })).followed, 'also under the older name');
});

test('an error says what to do next', async (t) => {
  const { call, file, save } = desk(t, { typed: true });
  const path = file('visit.c1rec', shop());
  save([path]);
  const wrong = [
    ['events', {}, /Missing recording: "live" .* recordings lists/],
    ['why', { recording: path }, /Missing event: .* events and find list them/],
    ['overview', { recording: 'shop' }, /No recording shop\. recordings lists/],
    ['overview', { recording: 99 }, /No instance 99; recordings lists/],
    [
      'what_if',
      { recording: path, api: 'a', value: 'b' },
      /works on a saved session\. import \{"recording": ".*gives its number/,
    ],
    ['events', { recording: 1, sort: 'x' }, /Unknown argument sort\. events takes recording, kind/],
    ['find', { recording: 1, text: 'https://a.example/x…200…y' }, /was shortened for you/],
  ];
  for (const [verb, input, what] of wrong) await assert.rejects(call(verb, input), what, verb);
});

test('a recording can be listed and saved without a command line', async (t) => {
  const { call, file } = desk(t, { typed: true });
  const path = file('visit.c1rec', shop());
  assert.equal((await call('recordings')).total, 0);
  const { recording } = await call('import', { recording: path, label: 'first visit' });
  assert.equal(recording, '1');
  const { saved, now } = await call('recordings');
  assert.deepEqual([saved.length, saved[0].recording], [1, recording]);
  assert.match(now.note, /not open/);
  fs.appendFileSync(path, 'more'); // The browser goes on writing into its file
  assert.ok((await call('overview', { recording })).pages.length);
  assert.match((await call('import', { recording })).note, /saved already/);
});

test('long addresses are cut, never two into the same, and whole where one is asked for', async (t) => {
  const { call, file } = desk(t, { typed: true });
  const site = new Site();
  const at = site.script(`${HOME}app.js`, 'function look(){}');
  const long = (n) => `https://shop.example/${'a'.repeat(100)}${n}${'b'.repeat(200)}/end-of-the-address-that-stays`;
  for (const n of [1, 1, 2]) site.request(at(1), long(n));
  const recording = file('long.c1rec', site.end());
  const { events, addresses } = await call('events', { recording, kind: 'send' });
  const urls = events.map((e) => JSON.stringify(e).match(/https:\/\/shop\.example\/a[^"]*/)[0]);
  assert.match(urls[0], /…\d+…/);
  assert.ok(urls[1].length < urls[0].length, 'shorter when it comes again');
  assert.notEqual(urls[2], urls[0]);
  assert.match(addresses, /left out/);
  assert.ok(JSON.stringify(await call('request', { recording, event: events[0].event })).includes(long(1)));
  assert.deepEqual(shorter('events', { at: 12.3456789, value: 0.123456789 }), { at: 12.3, value: 0.123456789 });
});

test('an overview shows a few readings of a group with their values, and names the others', async (t) => {
  const { call, file } = desk(t, { typed: true });
  const site = new Site();
  const at = site.script(`${HOME}app.js`, 'function look(){}');
  const names = ['width', 'height', 'availWidth', 'availHeight', 'colorDepth', 'pixelDepth'];
  for (const name of names) site.read(at(1), 'Screen', `get ${name}`, 7, { kind: 'number' });
  const { pages } = await call('overview', { recording: file('screen.c1rec', site.end()) });
  const rows = pages[0].takes['Screen and window'];
  assert.deepEqual(rows.slice(0, 4).map((r) => r.api), names.slice(0, 4).map((n) => `Screen.${n}`)); // prettier-ignore
  assert.deepEqual(rows[4], { more: '2 more', others: ['Screen.colorDepth', 'Screen.pixelDepth'] });
});

test('overview and slice count the same requests as failed', async (t) => {
  const { call, file } = desk(t);
  const site = new Site();
  const at = site.script(`${HOME}app.js`, 'function look(){}');
  for (const status of [200, 304, 404, 500]) site.request(at(1), `${HOME}x${status}`, { status });
  const recording = file('failed.c1rec', site.end());
  const { pages } = await call('overview', { recording });
  assert.equal(pages[0].sends[0].failed, 2);
  const { answers_4xx, answers_5xx, net_errors } = pages[0].sends[0];
  assert.deepEqual([answers_4xx, answers_5xx, net_errors], [1, 1, undefined]);
  const { rows } = await call('slice', { recording, view: 'hosts' });
  assert.equal(rows[0].failed, 2);
});

test('a tool that runs a recording again says that a browser starts', (t) => {
  const { verbs } = desk(t);
  const { tools } = toolList(verbs, { all: true });
  const isSaid = ({ description }) => description.endsWith('Can start a hidden browser.');
  const replays = /\breplays?\b.*\boffline|\boffline replay|runs? .*again offline/i;
  const silent = tools.filter(
    (tool) => replays.test(tool.description + JSON.stringify(tool.inputSchema)) && !isSaid(tool),
  );
  assert.deepEqual(silent.map((tool) => tool.name), []); // prettier-ignore
  for (const name of ['vm', 'payload', 'extract', 'deobfuscate']) {
    const tool = tools.find((one) => one.name === name);
    assert.ok(isSaid(tool) && tool.annotations.readOnlyHint, name);
  }
  assert.ok(!isSaid(tools.find((one) => one.name === 'events')));
});
