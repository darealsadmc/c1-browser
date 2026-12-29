// A panel says "No difference" only of what was compared, and a list that is cut says how much is missing.
import assert from 'node:assert/strict';
import test from 'node:test';
import { desk } from './desk.js';
import { Site } from './shop.js';
import { shownBy } from './shown-panel.js';

const text = (value) => ({ value, kind: 'string' });
const IN = 'https://shop.example/in';
const post = (fields) => (site, at) => site.request(at(1), IN, { method: 'POST', body: 'a=1', ...fields });
const cookie = (line) => (site, at) => site.cookie(at(1), line);
const message = (value) => (site, at) => site.message(at(1), value);
const ask =
  (...names) =>
  (site, at) => {
    for (const name of names) site.read(at(1), 'WebGLRenderingContext', 'getParameter', 'x', { args: [text(name)] });
  };
const stored = (value) => (site, at) => site.read(at(1), 'Storage', 'getItem', value, { args: [text('id')] });
const reads = (times) => (site, at) => {
  for (let n = 0; n < times; n++) site.read(at(1), 'Navigator', 'get language', 'de');
};

async function compared(t, ...does) {
  const { call, file } = desk(t);
  const [a, b] = does.map((act, n) => {
    const site = new Site();
    act(site, site.script('https://cdn.example/a.js', 'function f(){}'));
    return file(`${n}.c1rec`, site.end());
  });
  return shownBy((await call('show_compare', { a, b })).panel);
}

for (const [what, named, one, other] of [
  ['the body of a request', 'bodies', post({}), post({ body: 'a=2' })],
  [
    'the query of a request',
    'queries',
    (s, at) => s.request(at(1), `${IN}?a=1`),
    (s, at) => s.request(at(1), `${IN}?a=2`),
  ],
  ['a status', 'statuses', post({}), post({ status: 403 })],
  ['an answer', 'answers of requests', post({ answer: 'yes' }), post({ answer: 'no' })],
  ['the value of a cookie', 'stored values', cookie('id=one'), cookie('id=two')],
  ['a value read from storage', 'values read from storage', stored('one'), stored('two')],
  ['a message', 'messages', message('one'), message('two')],
  ['how often something was read', 'how often something happened', reads(1), reads(50)],
])
  test(`the panel does not say that nothing differs when it is ${what}`, async (t) => {
    const said = await compared(t, one, other);
    assert.match(said, /^No difference in what was compared: names of APIs/m);
    assert.ok(said.split('Not compared: ')[1]?.includes(named), said);
  });

const PLACE = 'https://shop.example/';
const inline =
  (...codes) =>
  (site) =>
    codes.forEach((code) => site.script(PLACE, code));
for (const [what, one, other, seen] of [
  ['another first script', ['one(12)', 'same()'], ['two()', 'same()'], /shop\.example\/7 B5 B/],
  ['one script less', ['one()', 'same()'], ['same()'], /shop\.example\/5 Bnothing/],
])
  test(`the panel shows ${what} at an address that several scripts have`, async (t) => {
    const said = await compared(t, inline(...one), inline(...other));
    assert.doesNotMatch(said, /No difference/);
    assert.match(said, /Changed scripts/);
    assert.match(said, seen);
  });

test('the panel says that code without an address was not compared', async (t) => {
  const made = (code) => (site) => site.script('', code);
  const said = await compared(t, made('one()'), made('two()'));
  assert.match(said, /^No difference in what was compared: .*scripts with an address$/m);
  assert.match(said, /Not compared: .*code without an address, such as that of eval/);
});

test('the panel shows an argument that only one recording asked for', async (t) => {
  const said = await compared(t, ask('vendor'), ask('renderer'));
  assert.doesNotMatch(said, /No difference/);
  assert.match(said, /other arguments[^]*getParameter\("vendor"\)[^]*getParameter\("renderer"\)/);
});

test('the panel gives the event where storage was asked for another name', async (t) => {
  const named = (name) => (site, at) => site.read(at(1), 'Storage', 'getItem', 'x', { args: [text(name)] });
  assert.match(await compared(t, named('one'), named('two')), /other arguments\nStorage\.getItem, event 1/);
});

test('the panel says how many different values and arguments it does not list', async (t) => {
  const many = (value) => (site, at) => {
    for (let n = 0; n < 30; n++) site.read(at(1), 'Navigator', 'canShare', value, { args: [text(`key ${n}`)] });
  };
  const values = await compared(t, many('one'), many('two'));
  assert.match(values, /different value[^]*canShare\("key 11"\)"one""two"\nand 18 more/);
  const names = Array.from({ length: 30 }, (_, n) => `name ${n}`);
  const asked = await compared(t, ask('both', ...names), ask('both'));
  assert.match(asked, /other arguments[^]*name 11[^]*and 18 more/);
});

test('the panel says what the comparison left out', async (t) => {
  const changing = (word) => (site, at) => {
    for (let n = 0; n < 9; n++) site.read(at(1), 'Navigator', 'get language', `${word} ${n}`);
  };
  assert.match(await compared(t, changing('a'), changing('b')), /Values left out: 1 questions with more than 3 values/);
});

test('the panel of a site says how much of a list and of an opened row is missing', async (t) => {
  const { call, file } = desk(t);
  const site = new Site();
  const at = site.script('https://cdn.example/a.js', 'function f(){}');
  for (let n = 0; n < 4015; n++) site.read(at(1), 'Navigator', 'get userAgent', `agent ${n}`);
  for (let n = 0; n < 71; n++) site.request(at(1), `https://h${n}.example/`);
  const recording = file('a.c1rec', site.end());
  const { panel, told } = await call('show_site', { recording });
  assert.equal(told.total.hosts, 71);
  assert.match(shownBy(panel), /Hosts by upload[^]*and 65 more[^]*Scripts/);
  const { panel: opened } = await call('show_site', { recording, row: 'reads', name: panel.reads[0].group });
  assert.match(shownBy(opened), /last 40 of 4,015/);
});
