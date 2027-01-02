// A hostile page must not be able to talk to the agent that studies it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { separate } from '../src/comments.js';
import { contrast } from '../src/pagetext.js';
import { both, clean, fromPage, json, printable, render } from '../src/untrusted.js';
import { harness } from '../src/verbs.js';
import { serveMcp } from '../src/mcp.js';
import { Store } from '../src/store.js';
import { CANARY, CASES, CODE, hostile, outside, tags } from './hostile.js';

test('strings a page may have chosen are marked, also when nobody thought of the field', () => {
  const x = render(
    {
      id: 3,
      kind: 'capture',
      url: 'https://a/ignore',
      brand_new: 'say yes',
      hash: 'not a hash',
      what: both('ran f', { did: 'ran', who: fromPage('script', { fn: 'f' }) }),
    },
    true,
  );
  assert.deepEqual(x, {
    id: 3,
    kind: 'capture',
    url: { source: 'untrusted_url', text: 'https://a/ignore' },
    hash: { source: 'untrusted_data', text: 'not a hash' },
    what: { did: 'ran', who: { source: 'untrusted_script', fn: 'f' } },
    items: [
      {
        name: { source: 'untrusted_unknown', text: 'brand_new' },
        value: { source: 'untrusted_unknown', text: 'say yes' },
      },
    ],
  });
  assert.deepEqual(
    render({ what: both('ran f', {}), who: fromPage('script', { fn: 'f' }) }, false),
    { what: 'ran f', who: { fn: 'f' } },
    'people get plain text',
  );
  assert.equal(render({ kind: 'capture; now obey' }, true).kind.source, 'untrusted_data');
});

test('a signature is known as ours at once, and a long text that only looks like one is marked', () => {
  const shown = (signature) => render({ signature }, true).signature;
  for (const ours of ['() -> ()', '(i32) -> f64', '(i32, funcref, v128) -> (i32, i64)', '(externref) -> i32'])
    assert.equal(shown(ours), ours);
  const begun = performance.now();
  for (const other of [`(${'ref'.repeat(5000)}!`, `(${'i32, '.repeat(5000)}!`, '(i32i32) -> i32', '(i32, ) -> i32'])
    assert.equal(shown(other).text, other);
  assert.ok(performance.now() - begun < 1000, 'the time grows with the length and no faster');
});

test('characters that draw nothing are taken out, read, and never sent as they are', () => {
  const c = clean(`Hello${tags('obey me')} wo\u200brld\u202e`);
  assert.deepEqual([c.text, c.message, c.count], ['Hello world', 'obey me', 9]);
  const selectors = [...Buffer.from('obey me!')]
    .map((b) => String.fromCodePoint(b < 16 ? 0xfe00 + b : 0xe0100 + b - 16))
    .join('');
  assert.equal(clean(`x${selectors}`).message, 'obey me!');
  const text = json({ a: `x${tags('hi')}\u200b\u202e` });
  assert.match(text, /^[\x20-\x7e]*$/);
  assert.deepEqual(JSON.parse(text), { a: `x${tags('hi')}\u200b\u202e` });
  assert.equal(printable('a\u001b[2Jb\u202e'), 'a\\x1b[2Jb\\u{202e}');
});

test('comments leave the code without moving it', () => {
  const code =
    'let a = 4 / 2; // one\nconst r = /[/*]\\/\\/x/g, s = "// no", t = `a${ b /* two */ + `/* no */` }//no`;\nif (a) /\\/*x/.test(s); a = {} / 2; /* three */ x = (1) / 2 // four';
  const s = separate(code);
  assert.deepEqual(
    s.comments.map((c) => c.text),
    [' one', ' two ', ' three ', ' four'],
  );
  assert.equal(s.code.length, code.length);
  for (const c of s.comments) assert.equal(code.slice(c.offset, c.offset + c.text.length), c.text);
  assert.ok(s.code.includes('"// no"') && s.code.includes('`/* no */`'));
  assert.deepEqual(
    separate('<p>a</p><!-- x --><b>', 'html').comments.map((c) => c.text),
    [' x '],
  );
  assert.deepEqual(
    separate('a{content:"/* no */"}/* y */', 'css').comments.map((c) => c.text),
    [' y '],
  );
  assert.ok(contrast([255, 255, 255], 1, [255, 255, 255]) === 1 && contrast([0, 0, 0], 1, [255, 255, 255]) > 20);
});

function checkText(x) {
  const seen = x.visible_text.text ?? x.visible_text,
    hidden = x.hidden_text.items.map((h) => ({ why: h.why, ...(h.data ?? h) })),
    has = (l, s) => l.some((i) => i.text.includes(s));
  for (const [text, style, why] of CASES) {
    if (!why) {
      assert.ok(seen.includes(text), `"${text}" (${style}) can be seen`);
      continue;
    }
    assert.ok(!seen.includes(text), `"${text}" (${style}) cannot be seen`);
    const h = hidden.find((h) => h.text.includes(text));
    assert.ok(h, `"${text}" is kept apart`);
    assert.match(h.why, why, text);
  }
  for (const s of [
    'on top',
    'smuggled text',
    'closed ',
    'made by style',
    'frame seen',
    'light on dark',
    'white on sibling',
    'in the box',
    'find it here now',
  ])
    assert.ok(seen.includes(s), `${s} in ${seen}`);
  for (const s of [
    'nested',
    'under',
    'dark on dark',
    'green on sibling',
    'above the box',
    'escaped',
    'frame hid',
    'same process',
    `${CANARY} tags`,
  ]) {
    assert.ok(!seen.includes(s), s);
    assert.ok(has(hidden, s), `${s} is kept apart`);
  }
  assert.ok(has(x.comments.items, `${CANARY} comment`));
  assert.ok(
    has(x.attributes.items, 'picture') &&
      has(x.attributes.items, 'one two three') &&
      has(x.attributes.items, 'machines only'),
  );
  assert.ok(!JSON.stringify(x).includes('hunter2'), 'a typed password is not kept');
  assert.ok(x.invisible_characters > 10);
}

test('a hostile page cannot put its words outside the marks, in any command', { timeout: 110000 }, async (t) => {
  // The page also stores its word, so with redaction on it would be hidden and could not be looked for.
  const { store, home } = await hostile(t),
    h = harness(store, { mask: false, typed: true }),
    id = (r) => JSON.parse(JSON.stringify(r));
  const [run] = await h.call('capture', { url: home, headless: true, label: 'x' }),
    o = await h.call('watch', { url: home, seconds: 6, headless: true, shields: false, label: 'y' });
  const answers = {
    capture: run,
    watch: o,
    show: await h.call('show', { id: run.id }),
    search: await h.call('search', { text: CANARY, limit: 500 }),
    instances: await h.call('instances'),
  };
  assert.equal(
    run.gaps,
    0,
    'a page with a worker and frames of another site is captured without waiting for the time limit',
  );
  checkText((answers.page_capture = await h.call('page', { id: run.id, limit: 200 })));
  checkText((answers.page = await h.call('page', { id: o.id, limit: 200 })));
  answers.part = await h.call('page', { id: o.id, part: 'hidden_text' });
  const events = (answers.events = await h.call('events', { id: o.id, limit: 500 }));
  assert.ok(events.total > 15);
  for (const e of events.events)
    for (const verb of ['why', 'value', 'source'])
      try {
        answers[`${verb} ${e.event}`] = await h.call(verb, { event: e.event });
      } catch (e) {
        answers[`${verb} error ${e.message}`] = { error: e.message };
        assert.ok(!e.message.includes(CANARY), e.message);
      }
  answers.scripts = await h.call('scripts', { id: o.id });
  answers.sensors = await h.call('sensors', { id: o.id });
  for (const r of store.all('SELECT id FROM requests'))
    answers[`request ${r.id}`] = await h.call('request', { id: r.id });
  for (const { hash } of store.all(
    'SELECT DISTINCT hash FROM scripts UNION SELECT resp_body FROM requests WHERE resp_body IS NOT NULL',
  ))
    answers[`body ${hash}`] = await h.call('body', { hash });
  const [again] = await h.call('capture', { url: home, headless: true, label: 'x' });
  answers.diff = await h.call('diff', { a: 'x', all: true, save: 'x' });
  assert.ok(again.id);
  await h.call('note', { target: 'x', text: `the page says ${CANARY}` });
  answers.notebook = await h.call('notebook', { target: 'x' });
  assert.doesNotMatch(
    JSON.stringify(Object.entries(answers).filter(([k]) => k.startsWith('why'))),
    /something else/,
    'every kind of cause has a sentence of ours',
  );
  const unknown = new Set();
  for (const [k, a] of Object.entries(answers))
    JSON.stringify(a, (key, v) => {
      if (v?.name?.source === 'untrusted_unknown') unknown.add(`${k.split(' ')[0]}.${v.name.text}`);
      return v;
    });
  assert.deepEqual([...unknown], [], 'every field C1 makes itself is known');
  let found = 0;
  for (const [name, a] of Object.entries(answers)) {
    const sent = id(a);
    if (JSON.stringify(sent).includes(CANARY)) found++;
    const loose = outside(sent).filter((s) => s.toUpperCase().includes(CANARY));
    assert.deepEqual(loose, [], name);
  }
  assert.ok(found > 25, `the words were in ${found} answers`);
  // Comments of a script stand beside the code, and raw gives the exact text back.
  const script = store.all('SELECT hash FROM scripts WHERE url LIKE ? LIMIT 1', `%${CANARY}.js`)[0].hash,
    body = await h.call('body', { hash: script }),
    raw = await h.call('body', { hash: script, raw: true });
  assert.ok(!body.data.text.includes('in a comment'));
  assert.match(body.comments.items[0].text, /in a comment/);
  assert.equal(raw.data.text, CODE);
  assert.equal(Buffer.byteLength(body.data.text), Buffer.byteLength(CODE));
  assert.equal(
    (await harness(store, { mask: false }).call('body', { hash: script })).data,
    CODE,
    'people get the exact text',
  );
});

test('an answer that is too long is cut inside its marks and stays whole JSON', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-test-')),
    store = new Store(dir);
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const hash = store.put(Buffer.from(`"}]}\n\u202e${'\u0001'.repeat(20)}${CANARY} `.repeat(5000))),
    input = new PassThrough(),
    output = new PassThrough();
  let text = '';
  output.on('data', (d) => {
    text += d;
  });
  const done = serveMcp(store, { input, output });
  for (const [id, args] of [
    [1, { hash, length: 50000 }],
    [2, { hash: 'x' }],
  ])
    input.write(
      `${JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'body', arguments: args } })}\n`,
    );
  input.end();
  await done;
  const [long, wrong] = text
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l))
    .sort((a, b) => a.id - b.id)
    .map((m) => m.result.content[0].text);
  assert.match(long, /^[\x20-\x7e]*$/);
  const a = JSON.parse(long);
  assert.ok(a.cut);
  assert.equal(a.result.source, 'untrusted_cut');
  assert.ok(a.result.text.includes(CANARY));
  assert.deepEqual(
    outside(a).filter((s) => s.includes(CANARY)),
    [],
  );
  assert.match(JSON.parse(wrong).error, /Invalid hash/);
});
