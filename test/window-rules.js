// The rules that hold in every window of C1, tried with a real mouse and keys in each place of every-window.js:
// quiet, and while a site goes on. test/windows-*.test.js run them for a few windows each.
import assert from 'node:assert/strict';
import test from 'node:test';
import { skip, until } from './c1-page.js';
import { ask, mouseOf, nameOf, placeOf, wait, windows } from './every-window.js';
import { the } from './hands.js';

const SHIFT = 8;
const GROWS = 250; // Milliseconds between two pieces of what a busy site does

function toolsFor(o, place) {
  const { c1 } = o;
  const mouse = mouseOf(c1);
  const about = (name) => () => ask(c1, name, place.list);
  const rows = about('rows');
  const scroll = about('scroll');
  // A press has done what it does when nothing changes any more.
  const still = async (what) => {
    let last;
    for (let n = 0; n < 30; n++) {
      const now = JSON.stringify(await what());
      if (now === last) return JSON.parse(now);
      last = now;
      await wait(120);
    }
    return JSON.parse(last);
  };
  const effect = async () => ({
    view: await ask(c1, 'view'),
    chosen: (await rows()).filter((r) => r.isChosen).map((r) => r.key),
    said: await ask(c1, 'said'),
  });
  return { ...o, mouse, rows, scroll, effect, still, wheel: (at, by) => mouse.wheel(at, by) };
}

const wordsOf = (text) => text.replace(/\s+/g, ' ').trim();

const RULES = {
  async 'a click and the wheel at once mark nothing, and the list stays where it was turned to'(o, place) {
    const row = (await o.still(o.rows))[2];
    const from = await o.scroll();
    await o.mouse.press(row.at);
    await o.wheel(row.at, 240);
    await wait(700);
    assert.equal(await ask(o.c1, 'marked'), 0, 'nothing is marked');
    if (!place.leads && !place.isMoved) assert.equal(await o.scroll(), from + 240, 'the height the wheel gave');
  },

  async 'marked text stays what it is while somebody scrolls, and is copied whole'(o, place) {
    const rows = await o.still(o.rows);
    await o.mouse.drag(rows[1].at, rows[4].at);
    const copied = await ask(o.c1, 'copied');
    assert.ok(copied.split('\n').length >= 4, `at least four lines: ${JSON.stringify(copied)}`);
    const from = await o.scroll();
    const way = from + 200 < (await ask(o.c1, 'most', place.list)) ? 900 : -900;
    await o.wheel(rows[3].at, way);
    await wait(o.isBusy ? 900 : 300);
    assert.notEqual(await o.scroll(), from, 'it scrolled');
    assert.equal(await ask(o.c1, 'copied'), copied);
    await o.wheel(rows[3].at, -way);
    await wait(300);
    assert.equal(await ask(o.c1, 'copied'), copied, 'and back again');
  },

  async 'a press on marked text opens its row, as a press beside it does'(o, place) {
    const rows = await o.still(o.rows);
    await o.mouse.drag(rows[1].at, rows[4].at);
    assert.ok(await ask(o.c1, 'marked'), 'something is marked');
    const before = await o.effect();
    await o.mouse.press(rows[2].at);
    await wait(300);
    assert.equal(await ask(o.c1, 'marked'), 0, 'the mark is gone');
    if (place.view !== 'Bytes') assert.notDeepEqual(await o.still(o.effect), before);
  },

  async 'every row stays in its line, and no text stands outside of its cell'(o, place) {
    if (place.list === '.lines' || place.view === 'Bytes') return;
    await o.still(o.rows);
    const over = `[...document.querySelectorAll('#view .row > *')].filter((c) => {
      const [cell, row] = [c, c.parentElement].map((e) => e.getBoundingClientRect());
      const hides = getComputedStyle(c).overflowX !== 'visible';
      return cell.height && (cell.bottom > row.bottom + 1 || cell.right > row.right + 1 || (!hides && c.scrollWidth > c.clientWidth + 1));
    }).slice(0, 5).map((c) => c.innerText.slice(0, 80))`;
    assert.deepEqual(await o.c1(over), []);
  },

  async 'no value that is missing is written as "undefined", before a press and after it'(o) {
    const isOdd = () => o.c1('document.body.innerText.match(/.*(\\bundefined\\b|\\bNaN\\b|\\[object ).*/g) ?? []');
    assert.deepEqual(await isOdd(), []);
    await o.mouse.press((await o.still(o.rows))[2].at);
    await wait(300);
    await o.still(o.effect);
    assert.deepEqual(await isOdd(), []);
  },

  async 'Shift and a click mark from the row clicked last'(o, place) {
    if (place.leads) return;
    const one = (await o.still(o.rows))[1];
    await o.mouse.press(one.at);
    await o.still(o.effect);
    const placeIn = (rows) => rows.findIndex((r) => r.key === one.key);
    const rows = await until('the row that was clicked in sight', o.rows, (all) => placeIn(all) >= 0);
    const at = placeIn(rows);
    await o.mouse.press(rows[at + 4].at, { modifiers: SHIFT });
    await wait(200);
    const lines = (await ask(o.c1, 'copied')).split('\n');
    // Between two rows of code are lines without a word, which rows() leaves out.
    const least = 5;
    assert.ok(lines.length >= least, `five rows or more: ${JSON.stringify(lines)}`);
    if (place.list !== '.lines') assert.equal(lines.length, least);
  },

  async 'a press does the same while the view is paused'(o, place) {
    const { key } = (await o.still(o.rows))[3];
    const press = async (tools) => {
      const row = (await tools.rows()).find((r) => r.key === key);
      assert.ok(row, 'the same row is in sight');
      await tools.mouse.press(row.at);
      await wait(300);
      return tools.still(tools.effect);
    };
    const before = await o.effect();
    const quiet = await press(o);
    if (place.view !== 'Bytes') assert.notDeepEqual(quiet, before, 'a press does something');
    const paused = await o.again();
    await paused.click(the('#pause'));
    await until('the pause', () => paused.c1("document.getElementById('pause').getAttribute('aria-pressed')"), (p) => p === 'true'); // prettier-ignore
    assert.deepEqual(await press(paused), quiet);
  },

  async 'back leads to the same row at the same height'(o, place) {
    let rows = await o.still(o.rows);
    await o.wheel(rows[2].at, place.isShort ? 48 : 240);
    rows = await o.still(o.rows);
    const start = { view: place.view, height: await o.scroll() };
    await o.mouse.press(rows[3].at);
    await wait(300);
    const pressed = await o.still(o.effect);
    const height = place.leads ? start.height : await o.scroll();
    if (!place.leads) {
      if (!place.isMoved) assert.equal(height, start.height, 'the press leaves the list where it is');
      assert.ok(place.view === 'Bytes' || pressed.chosen.includes(rows[3].key), 'the row is shown as chosen');
      await o.click(the('#tabs button', place.view === 'Network' ? /^Trace/ : /^Network/));
      await until('another view', () => ask(o.c1, 'view'), (v) => v !== place.view); // prettier-ignore
      await wait(300);
    }
    await o.click(the('#turn-back'));
    await until('the view again', () => ask(o.c1, 'view'), (v) => v === place.view); // prettier-ignore
    await wait(400);
    assert.equal(await o.still(o.scroll), height);
    if (!place.leads) assert.deepEqual(await o.still(o.effect), pressed);
  },
};

const BUSY = {
  'a click and the wheel at once mark nothing, and the list stays where it was turned to': undefined,
  'marked text stays what it is while somebody scrolls, and is copied whole': undefined,
  async 'Shift and a click mark from the row clicked last, wherever it went meanwhile'(o, place) {
    if (place.leads) return;
    const one = (await o.rows())[2];
    await o.mouse.press(one.at);
    await wait(1500); // New rows come in, in some lists in front of it
    const rows = await until('the row that was clicked in sight', o.rows, (all) => all.some((r) => r.key === one.key));
    const from = rows.findIndex((r) => r.key === one.key);
    const to = from + 4 < rows.length ? from + 4 : from - 4;
    await o.mouse.press(rows[to].at, { modifiers: SHIFT });
    await wait(200);
    const lines = (await ask(o.c1, 'copied')).split('\n');
    assert.equal(lines.length, 5, JSON.stringify(lines));
  },
  async 'a press is shown while the site goes on'(o, place) {
    for (const n of [2, 5]) {
      const row = (await o.rows())[n];
      await o.mouse.press(row.at);
      if (place.leads) {
        await until('another view', () => ask(o.c1, 'view'), (v) => v !== place.view, 3); // prettier-ignore
        return;
      }
      await until(`row ${n} chosen`, o.rows, (rows) => rows.some((r) => r.isChosen && r.key === row.key), 3); // prettier-ignore
    }
  },
};
for (const name of Object.keys(BUSY)) BUSY[name] ??= RULES[name];

/** The rules in these places, in one browser. */
export function rulesIn(...names) {
  test(`${names.join('; ')}: what holds in every window`, { skip, timeout: 280_000 }, async (t) => {
    const { open } = await windows(t);
    for (const place of names.map(placeOf)) {
      const kinds = [['', RULES], ...(place.isFixed ? [] : [[', site busy', BUSY]])];
      for (const [word, rules] of kinds)
        for (const [name, rule] of Object.entries(rules))
          await t.test(`${nameOf(place)}${word}: ${name}`, { skip: place.skip }, async () => {
            const opened = [];
            const again = async () => {
              const o = toolsFor(await open(place), place);
              opened.push(o);
              return Object.assign(o, { again });
            };
            const o = await again();
            o.isBusy = Boolean(word);
            if (word) o.live.every(GROWS);
            try {
              await rule(o, place);
            } finally {
              o.live?.stop();
              for (const { c1 } of opened) await c1.close();
            }
          });
    }
  });
}
