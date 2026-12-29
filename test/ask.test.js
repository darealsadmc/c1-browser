// Precise questions to one recording, without a browser.
import assert from 'node:assert/strict';
import test from 'node:test';
import { desk } from './desk.js';
import { CANARY, outside, unknownFields } from './hostile.js';
import { AGENT, HOME, PICTURE, shop, Site } from './shop.js';

const SESSION = 'q8c1-77aa-visitor';
const question = (recording, call) => (name, input) => call('ask', { recording, question: name, ...input });

test('the first record of a value says where it came from, and why', async (t) => {
  const { call, file } = desk(t);
  const ask = question(file('shop.c1rec', shop()), call);
  const session = await ask('first', { text: SESSION });
  assert.match(session.answer, /answer of a server/);
  assert.match(session.first.what, /^GET https:\/\/shop\.example\/session/);
  assert.ok(session.first.seen_ms > session.first.ms, 'when it had come, not when it was asked for');
  assert.equal(session.sure, true);
  assert.deepEqual(
    session.then.items.map((i) => i.part),
    ['made', 'used', 'used'],
  );
  const agent = await ask('first', { text: AGENT });
  assert.match(agent.answer, /browser API/);
  assert.equal(agent.first.what.slice(0, 24), 'read Navigator.userAgent');
  assert.match(agent.because[0].who, /^look /);
  assert.equal((await ask('first', { text: '1920' })).sure, false);
  assert.match((await ask('first', { text: 'never seen anywhere' })).answer, /No value/);
});

test('a value that was only used is not said to have come from anywhere', async (t) => {
  const { call, file } = desk(t);
  const site = new Site();
  const at = site.script('https://cdn.example/a.js', 'send("made-by-the-page")');
  const text = { value: 'made-by-the-page', kind: 'string' };
  site.read(at(1), 'TextEncoder', 'encode', Buffer.from(text.value), { kind: 'object Uint8Array', args: [text] });
  site.wasm(at(1), 'out', [], { api: 'env', memory: undefined, results: [{ value: 123456789, kind: 'i32' }] });
  site.wasm(at(1), 'make', [], { results: [{ value: 987654321, kind: 'i32' }] });
  const ask = question(file('a.c1rec', site.end()), call);
  const made = await ask('first', { text: text.value });
  assert.match(made.answer, /used before anything recorded/);
  assert.equal(made.first.part, 'used');
  assert.equal(made.in_code_before.items[0].places[0].column, 7);
  assert.match((await ask('first', { text: '987654321' })).answer, /out of a WASM module/);
  assert.match((await ask('first', { text: '123456789' })).answer, /used before/, 'a script gave it to the module');
});

test('the functions that used an API are told apart from code that only names it', async (t) => {
  const { call, file } = desk(t);
  const extra = (site, at) => {
    // The shop has read it once already.
    for (const count of [2, 4]) site.read(at(1), 'Screen', 'get width', 1920, { count, total: count });
    const other = site.script('https://cdn.example/other.js', 'function size(){ return screen.width }');
    site.read(other(1), 'Screen', 'get height', 1080);
  };
  const ask = question(file('shop.c1rec', shop({ extra })), call);
  const { functions } = await ask('readers', { text: 'screen.' });
  assert.deepEqual(
    functions.items.map((f) => [f.who.split(' ')[0], f.readings, f.at_least, f.different_values]),
    [
      ['look', ['Screen.width'], 4, 1],
      ['size', ['Screen.height'], 1, 1],
    ],
  );
  const { functions: none, only_named_in: named } = await ask('readers', { text: 'Navigator.webdriver' });
  assert.equal(none.total, 0);
  assert.equal(named.items[0].places[0].line, 5);
});

test('everything between two moments, by event or by time', async (t) => {
  const { call, file, save } = desk(t);
  const source = file('shop.c1rec', shop());
  const ask = question(source, call);
  const all = await ask('between', { from_ms: 0, to_ms: 1000 });
  assert.deepEqual(all.totals, { send: 3, take: 4, store: 1, message: 2, wasm: 1 });
  const times = all.events.items.map((e) => e.ms);
  assert.deepEqual(
    times,
    times.toSorted((a, b) => a - b),
  );
  const events = all.events.items.map((e) => e.event);
  const part = await ask('between', { from: events[4], to: events[2] });
  assert.deepEqual(
    part.events.items.map((e) => e.event),
    events.slice(2, 5),
  );
  const [asked] = all.events.items.filter((e) => /session/.test(e.what) && e.what.startsWith('GET'));
  const later = await ask('between', { from_ms: asked.ms + 1, to_ms: asked.ms + 4 });
  assert.equal(later.answers_came.items[0].event, asked.event);
  await assert.rejects(ask('between', { from: 1 }), /Give either to or to_ms/);
  await assert.rejects(ask('between', { from: 1, from_ms: 1, to: 2 }), /Give either from/);
  await assert.rejects(ask('first', {}), /needs a text/);

  const id = save(source);
  const saved = await question(String(id), call)('between', { from_ms: 0, to_ms: 1000 });
  const listed = (await call('events', { id, limit: 500 })).events;
  assert.deepEqual(
    saved.events.items.map((e) => [e.event, e.ms]).toSorted((a, b) => a[0] - b[0]),
    listed.map((e) => [e.event, Math.round(e.ms)]),
    'a saved session tells the same events at the same times',
  );
});

test('words of the page stay inside their marks', async (t) => {
  const { call, file } = desk(t, { typed: true });
  const ask = question(file('shop.c1rec', shop({ words: CANARY })), call);
  const answers = [
    await ask('first', { text: CANARY }),
    await ask('first', { text: PICTURE.slice(0, 100) }),
    await ask('readers', { text: 'e' }),
    await ask('readers', { text: 'webdriver' }),
    await ask('between', { from_ms: 0, to_ms: 1000 }),
  ];
  for (const a of answers) {
    assert.ok(JSON.stringify(a).includes(CANARY));
    assert.deepEqual(
      outside(a).filter((s) => s.includes(CANARY)),
      [],
    );
    assert.deepEqual(unknownFields(a), []);
  }
});

for (const [how, body] of [
  ['a name in HTML', '<p>Z&uuml;rich-77aa-token-91</p>'],
  ['a number in HTML', '<p>Z&#252;rich-77aa-token-91 &#xFC;</p>'],
  ['two digits in a script', 'const t = "Z\\xfcrich-77aa-token-91";'],
  ['four digits in a script', "const t = 'Z\\u00fcrich-77aa-token-91';"],
])
  test(`what a server wrote in another spelling is found: ${how}`, async (t) => {
    const { call, file } = desk(t);
    const site = new Site(HOME);
    const at = site.script('https://shop.example/a.js', 'send()');
    site.request(at(1), 'https://shop.example/page', { answer: body });
    site.read(at(1), 'Element', 'get textContent', 'Zürich-77aa-token-91');
    const { answer } = await question(file('spelled.c1rec', site.end()), call)('first', {
      text: 'Zürich-77aa-token-91',
    });
    assert.match(answer, /answer of a server/);
  });

test('the name of a cookie and the address of a script are places too', async (t) => {
  const { call, file } = desk(t);
  const site = new Site();
  const at = site.script('https://cdn.example/plainly-named.js', 'function a(){}');
  site.cookie(at(1), 'only_a_name=5; path=/');
  const recording = file('a.c1rec', site.end());
  const ask = question(recording, call);
  const cookie = await ask('first', { text: 'only_a_name' });
  assert.match(cookie.answer, /used before anything recorded/);
  assert.match(cookie.first.what, /only_a_name/);
  const script = await ask('first', { text: 'plainly-named' });
  assert.deepEqual(script.in_code_before.items.map((s) => [s.in_address, s.count]), [[true, 0]]); // prettier-ignore
  const { total, code } = await call('find', { recording, text: 'plainly-named' });
  assert.deepEqual([total, code.total, code.items[0].in_address], [1, 1, true]);
  const asked = new Site();
  asked.script('https://cdn.example/plainly-named.js', 'function a(){}');
  asked.request(null, 'https://cdn.example/plainly-named.js', { answer: 'function a(){}' });
  const both = await call('find', { recording: file('b.c1rec', asked.end()), text: 'plainly-named' });
  assert.deepEqual([both.code, both.requests.total], [undefined, 1], 'the request says it already');
});
