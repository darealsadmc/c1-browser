// Columns made of what is inside of the requests: every part of a request, and values that do not fit in a cell.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { skip, until } from './c1-page.js';
import { openRecording, the } from './hands.js';
import { HOME, Site } from './shop.js';

const WIDE = { size: [1600, 900] };
const LONG = 'x'.repeat(299);
const ENDS = ['a1', 'b2', 'c3'];
const KINDS = ['start', 'move', 'end'];
const md5 = (text) => crypto.createHash('md5').update(text).digest('hex');

function recording() {
  const site = new Site();
  site.request(null, HOME, { answer: '<title>x</title>', got: 'content-type: text/html\n' });
  const at = site.script(`${HOME}a.js`, 'function a(){}');
  KINDS.forEach((type, n) =>
    site.request(at(1), `${HOME}event?id=${n}&tag=a&tag=${type}`, {
      method: 'POST',
      headers: `x-kind: k${n}\ncookie: sid=s${n}\n`,
      body: JSON.stringify({ event: { type, list: [n, 'two'], more: { deep: n } }, long: LONG + ENDS[n] }),
      answer: JSON.stringify({ ok: n === 1 }),
      got: `content-type: application/json\nserver: edge${n}\nlink: one\nlink: two${n}\n`,
    }),
  );
  return site.end();
}

test('each part of a request can be a column, and says all of its value', { skip, timeout: 90000 }, async (t) => {
  const { c1, again, click, key, menu, write } = await openRecording(t, recording(), 'Network', WIDE);
  // The cells of one column in the order of the rows, without the page itself, which has none of the fields.
  const column = (title) => `(() => {
    const at = [...document.querySelectorAll('#view .head > *')].findIndex((h) => h.innerText.trim() === ${JSON.stringify(title)});
    return at < 0 ? null : [...document.querySelectorAll('#view .row')].map((r) => r.children[at]).filter((c) => c.textContent)
      .map((c) => ({ text: c.textContent, title: c.title }));
  })()`; // prettier-ignore
  const values = async (page, title) =>
    (
      await until(
        title,
        () => page(column(title)),
        (cells) => cells?.length === 3,
      )
    ).map((c) => c.text);
  await until(
    'the requests',
    () => c1(`document.querySelectorAll('#view .row').length`),
    (n) => n === 4,
  );

  const input = the('.field-form input');
  const make = async (field) => {
    await menu(the('#view .head button', 'Path'));
    await write(input, field);
    await key('Enter');
    await key('Escape');
  };
  for (const [field, title, wanted] of [
    ['query:id', 'id', ['0', '1', '2']],
    ['query:tag', 'tag', KINDS.map((k) => `a, ${k}`)],
    ['header:x-kind', 'x-kind', ['k0', 'k1', 'k2']],
    ['cookie:sid', 'sid', ['s0', 's1', 's2']],
    ['sent:$.event.type', 'event.type', KINDS],
    ['got:$.ok', 'ok', ['false', 'true', 'false']],
    ['got-header:server', 'server', ['edge0', 'edge1', 'edge2']],
    ['got-header:link', 'link', ['one, two0', 'one, two1', 'one, two2']],
    ['sent:$.event.list', 'event.list', ['[0, two]', '[1, two]', '[2, two]']],
    ['sent:$.event.more', 'event.more', ['{deep: 0}', '{deep: 1}', '{deep: 2}']],
  ]) {
    await make(field);
    assert.deepEqual(await values(c1, title), wanted, field);
    await menu(the('#view .head button', 'Path'));
    await click(the('.field-form button', `× ${field}`));
    await key('Escape');
  }

  // The menu that made the column lists it at once, and no longer when it is taken away.
  await menu(the('#view .head button', 'Path'));
  const listed = () => c1(`[...document.querySelectorAll('#menu label')].some((l) => l.innerText.trim() === 'x-kind')`);
  await write(input, 'header:x-kind');
  await key('Enter');
  await until('its line', listed, Boolean);
  await click(the('.field-form button', '× header:x-kind'));
  await until('no line', listed, (is) => is === false); // prettier-ignore
  await key('Escape');

  // Values that begin alike for 300 letters are told apart.
  await make('sent:$.long');
  const long = await values(c1, 'long');
  assert.deepEqual(
    long,
    ENDS.map((end) => `${LONG}${end[0]}… (301 letters, md5 ${md5(LONG + end)})`),
  );

  // A press on its head sorts by it, and it is there on the next day until it is taken away.
  await make('sent:$.event.type');
  await click(the('#view .head button', 'event.type'));
  await until('by the kind', () => values(c1, 'event.type'), (v) => String(v) === 'end,move,start'); // prettier-ignore
  const next = await again();
  assert.deepEqual(await values(next.c1, 'event.type'), KINDS);

  // From an open body: the right button on the value. The first page is in the background now and lays nothing out.
  await next.click(the('#view .row', 'k1') + ` ?? ${the('#view .row', 'move')}`);
  await until('the body', () => next.c1(`${the('.halves .lines')}?.innerText`), (s) => /"two"/.test(s)); // prettier-ignore
  await next.menu(the('.halves .line', '"deep"'), { word: '1' });
  await next.click(the('#menu button', 'Column sent:$.event.more.deep'));
  assert.deepEqual((await values(next.c1, 'event.more.deep')).toSorted(), ['0', '1', '2']);

  // What is no field is marked and makes no column.
  await next.menu(the('#view .head button', 'Path'));
  await next.write(input, 'nothing');
  await next.key('Enter');
  assert.equal(await next.c1(`${input}.getAttribute('aria-invalid')`), 'true');
});
