// The Console view with a real mouse and keys: what a line shows, its values, its link, the filter, copying, and that
// nothing moves under the pointer while lines come.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { serveInterface } from '../scripts/interface.js';
import { skip, start, until } from './c1-page.js';
import { hands, openRecording, the } from './hands.js';
import { Site } from './shop.js';
import { folderOf } from './vm-loop.js';

const SOURCE = ['let x', 'function go(){console.log(1)}', 'function warn(){console.warn(2)}'].join('\n');
const obj = (p, more) => ({ k: 'object', c: 'Object', p, ...more });
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
const ROWS = "[...document.querySelectorAll('#view .row')]";
const textOf = (id) => `document.getElementById('${id}').innerText`;

function page() {
  const site = new Site();
  const at = site.script('https://shop.example/a.js', SOURCE);
  site.log(at(2), 'log', ['hello <b>you</b>']);
  for (let n = 0; n < 5; n++) site.log(at(2), 'log', ['again']);
  site.add('Console', { type: 2, edge: site.last, count: 10, offset: 1e6 });
  site.log(at(3), 'warn', ['take care', obj([['deep', obj([['deeper', 'found it']])], ['secret', { k: 'getter' }]], { m: 3 })]); // prettier-ignore
  site.log(at(3), 'error', ['first line\nsecond line']);
  site.log(at(2), 'group', ['a group']);
  site.log(at(2), 'log', ['inside']);
  site.log(at(2), 'groupEnd', []);
  site.add('Console', { type: 3, name: 'log', total: 1234 });
  site.log(at(2), 'log', [{ k: 'function', c: 'Function', t: 'go', at: [1, 0] }]);
  return site;
}

test('a line shows its level, text, number and place, and opens its values and its source', { skip, timeout: 120_000 }, async (t) => {
  const { c1, click, key, write } = await openRecording(t, page().end(), 'Console');
  const rows = () => c1(`${ROWS}.map((r) => r.innerText.replace(/\\s+/g, ' ').trim())`);
  const all = await until('the lines', rows, (r) => r.length === 8);
  assert.match(all[0], /log hello <b>you<\/b> go a\.js:2:1$/, 'text of a site is text');
  assert.match(all[1], /log again 14 go a\.js:2:1$/, 'one row for what came again, here and in the engine');
  assert.match(all[2], /warn take care \{deep: \{…\}, secret: \(getter, not read\), …\}/);
  assert.match(all[3], /error first line ↵ 1/);
  assert.match(all[6], /gap 1,?234 more lines of console\.log only counted/);
  const left = (n) => c1(`(() => { const w = document.createTreeWalker(${ROWS}[${n}].children[2], 4).nextNode(); const r = document.createRange(); r.selectNode(w); return r.getBoundingClientRect().left })()`); // prettier-ignore
  assert.equal((await left(5)) - (await left(4)), 12, 'a line of a group stands further in');

  await click(the('#view .row', 'take care'));
  await until('its values', () => c1(textOf('detail')), (s) => s.includes('VALUES') || s.includes('Values')); // prettier-ignore
  await click(the('#detail .tree summary', 'deep:'));
  await until('inside', () => c1(`${the('#detail .tree summary', /^deep: /)} && 1`), Boolean);
  await click(the('#detail .tree summary', /^deep: /));
  const tree = await until('the innermost', () => c1(textOf('detail')), (s) => s.includes('found it')); // prettier-ignore
  assert.match(tree, /secret: \(getter, not read\)/);
  assert.match(tree, /3 more, not recorded/);
  await key('j');
  await until('the whole text', () => c1(`${the('#detail .logged')}?.textContent`), (s) => s === 'first line\nsecond line'); // prettier-ignore

  // Words, levels and the filter.
  await click(the('#view .chips button', 'Warnings'));
  assert.equal((await until('one level', rows, (r) => r.length === 1)).length, 1);
  await click(the('#view .chips button', 'All'));
  await write(the('#find'), 'level:error');
  await until('the filter', rows, (r) => r.length === 1 && r[0].includes('first line'));
  await write(the('#find'), '');
  await until('all again', rows, (r) => r.length === 8);

  // The link leads to the source, and the row beside it does not.
  await click(the('#view .row .link', 'a.js:3:1'));
  await until('the code', () => c1('location.hash'), (h) => h === '#Code'); // prettier-ignore
  await until('its line', () => c1(textOf('view')), (s) => s.includes('console.warn(2)')); // prettier-ignore
}); // prettier-ignore

test('what was marked is copied, one line for each row', { skip, timeout: 90_000 }, async (t) => {
  const { c1, click } = await openRecording(t, page().end(), 'Console');
  await until('the lines', () => c1(`${ROWS}.length`), (n) => n === 8); // prettier-ignore
  await click(the('#view .row', 'hello'), { word: 'hello' });
  await click(the('#view .row', 'take care'), { word: 'take', modifiers: 8 });
  const copied = await c1(`(() => {
    const data = new DataTransfer();
    document.body.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, cancelable: true, bubbles: true }));
    return data.getData('text/plain') || String(getSelection());
  })()`);
  const lines = copied.split('\n');
  assert.equal(lines.length, 3, copied);
  // From the middle of the word that was pressed, as in any text.
  assert.match(lines[0], /lo <b>you<\/b>/);
  assert.match(lines[2], /\twarn\tta$/);
});

/** A recording that goes on, as the page of an open browser reads it. */
async function going(t) {
  const site = new Site();
  const at = site.script('https://shop.example/a.js', SOURCE);
  const say = (n) => site.log(at(2), n % 7 ? 'log' : 'warn', [`line ${n}`]);
  let [n, size] = [0, 0];
  for (; n < 200; n++) say(n);
  const file = `${folderOf(t)}/live.c1rec`;
  fs.writeFileSync(file, site.written);
  size = site.written.length;
  const more = (count) => {
    for (const end = n + count; n < end; n++) say(n);
    const all = site.written;
    fs.appendFileSync(file, all.subarray(size));
    size = all.length;
  };
  const server = await serveInterface(file, []);
  t.after(server.close);
  const browser = await start(t, { args: ['--window-size=1400,900'] });
  const c1 = await browser.open(`${server.url}#Console`);
  return { c1, more, ...hands(c1) };
}
const total = (c1) => () => c1("Number(/([\\d,]+) rows/.exec(document.querySelector('#view .facts').textContent)?.[1].replace(',', ''))"); // prettier-ignore

test('a row under the pointer stays there while lines come, and the end is followed', { skip, timeout: 120_000 }, async (t) => {
  const { c1, more, over } = await going(t);
  await until('the lines', total(c1), (n) => n === 200);
  const view = "document.getElementById('view')";
  await c1(`${view}.scrollTop = 24 * 60 + 5; 1`);
  await wait(300);
  await over(the('#view .row', 'line 70'));
  const placeOf = () => c1(`(() => { const r = ${the('#view .row', 'line 70')}; return [r.getBoundingClientRect().top, r.matches(':hover')]; })()`); // prettier-ignore
  const before = await placeOf();
  assert.equal(before[1], true);
  for (let k = 1; k <= 6; k++) {
    more(25);
    await until('more lines', total(c1), (n) => n === 200 + 25 * k);
    assert.deepEqual(await placeOf(), before);
  }
  await c1(`${view}.scrollTop = ${view}.scrollHeight; 1`);
  await wait(300);
  more(40);
  await until('the last line', () => c1(`!!${the('#view .row', 'line 389')}`), Boolean);
  const isAtEnd = () => c1(`${view}.scrollHeight - ${view}.clientHeight - ${view}.scrollTop`);
  await until('the end', isAtEnd, (rest) => rest < 2);
}); // prettier-ignore

test('an open value stays open while lines come', { skip, timeout: 90_000 }, async (t) => {
  const site = page();
  const file = `${folderOf(t)}/live.c1rec`;
  fs.writeFileSync(file, site.written);
  const server = await serveInterface(file, []);
  t.after(server.close);
  const browser = await start(t, { args: ['--window-size=1400,900'] });
  const c1 = await browser.open(`${server.url}#Console`);
  const { click } = hands(c1);
  await click(the('#view .row', 'take care'));
  await click(the('#detail .tree summary', 'deep:'));
  await until('inside', () => c1(textOf('detail')), (s) => s.includes('3 more, not recorded')); // prettier-ignore
  const size = site.written.length;
  site.log([{ script: 1, line: 2, column: 1 }], 'log', ['one more']);
  fs.appendFileSync(file, site.written.subarray(size));
  await until('the new line', () => c1(`!!${the('#view .row', 'one more')}`), Boolean);
  await wait(300);
  assert.match(await c1(textOf('detail')), /3 more, not recorded/);
});

const LINES = 300_000;
const MOST = 100; // Milliseconds for the quickest of several, as in test/interface-speed.test.js
test('300,000 lines scroll without a jump, and a step or a filter comes at once', { skip, timeout: 240_000 }, async (t) => {
  const site = new Site();
  const at = site.script('https://shop.example/a.js', SOURCE);
  for (let n = 0; n < LINES; n++) site.log(at(2 + (n % 2)), n % 50 ? 'log' : 'error', [`line ${n}`]);
  const { c1, key } = await openRecording(t, site.end(), 'Console');
  await until('all lines', () => c1("document.querySelector('#view .facts')?.textContent"), (s) => s === '300K rows', 120); // prettier-ignore
  // Each turn of the wheel moves what stands there by just as much, and no row is missing in between.
  const first = () => c1(`(() => {
    const top = document.querySelector('#view .head').getBoundingClientRect().bottom;
    const all = ${ROWS}.map((r) => [r.getBoundingClientRect().top, Number(/line (\\d+)/.exec(r.innerText)[1])]).sort((a, b) => a[0] - b[0]);
    const gaps = all.filter(([y], k) => k && Math.abs(y - all[k - 1][0] - 24) > 0.6).length;
    const shown = all.find(([y]) => y >= top);
    return { at: shown[1] * 24 - shown[0], gaps, high: all.at(-1)[0] };
  })()`);
  for (const start of [0, 3_000_000, 24 * LINES - 20_000]) {
    await c1(`document.getElementById('view').scrollTop = ${start}; 1`);
    await wait(200);
    let before = await first();
    for (let k = 0; k < 8; k++) {
      await c1.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 500, y: 500, deltaX: 0, deltaY: 240 });
      await wait(150);
      const now = await first();
      assert.ok(Math.abs(now.at - before.at - 240) < 1.5, `from ${start}: moved by ${now.at - before.at}`);
      assert.equal(now.gaps, 0);
      assert.ok(now.high > 700, 'rows down to the edge');
      before = now;
    }
  }
  const took = async (act) => {
    const times = await c1(`(async () => {
      const out = [];
      for (let k = 0; k < 5; k++) {
        const began = performance.now();
        (${act})(k);
        document.getElementById('view').getBoundingClientRect();
        out.push(performance.now() - began);
        await new Promise((ok) => setTimeout(ok, 30));
      }
      return out;
    })()`);
    t.diagnostic(`${times.map(Math.round)} ms: ${act}`);
    return Math.min(...times);
  };
  await c1('document.activeElement?.blur()');
  await key('j');
  assert.ok((await took("() => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))")) < MOST); // prettier-ignore
  assert.ok((await took("(k) => { const f = document.getElementById('find'); f.value = k % 2 ? '' : 'line 77'; f.dispatchEvent(new Event('input')); }")) < MOST); // prettier-ignore
}); // prettier-ignore
