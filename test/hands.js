// Mouse and keys for the tests of the C1 page: real events of the browser, at the place where a thing stands in sight.
import fs from 'node:fs';
import { serveInterface } from '../scripts/interface.js';
import { start, until } from './c1-page.js';
import { folderOf } from './vm-loop.js';

const KEYS = {
  Enter: { code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' },
  Escape: { code: 'Escape', windowsVirtualKeyCode: 27 },
  Backspace: { code: 'Backspace', windowsVirtualKeyCode: 8 },
  Tab: { code: 'Tab', windowsVirtualKeyCode: 9 },
  ArrowDown: { code: 'ArrowDown', windowsVirtualKeyCode: 40 },
  ArrowUp: { code: 'ArrowUp', windowsVirtualKeyCode: 38 },
  ArrowLeft: { code: 'ArrowLeft', windowsVirtualKeyCode: 37 },
  ArrowRight: { code: 'ArrowRight', windowsVirtualKeyCode: 39 },
};
const MODIFIERS = { alt: 1, ctrl: 2, shift: 8 };

/** An expression for the first element of `selector` whose text has `text` in it, or fits a pattern. */
export function the(selector, text) {
  const test =
    text instanceof RegExp ? `${text}.test(e.textContent)` : `e.textContent.includes(${JSON.stringify(text)})`;
  const all = `[...document.querySelectorAll(${JSON.stringify(selector)})].filter((e) => e.checkVisibility())`;
  return text === undefined ? `${all}[0]` : `${all}.find((e) => ${test})`;
}

export function hands(page) {
  // The middle of an element, or of the first `word` in it, once it stands still and nothing lies over it.
  async function spot(target, word) {
    const place = `(() => {
      const node = ${target};
      if (!node) return null;
      let box = node;
      if (${JSON.stringify(word ?? '')}) {
        const walk = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
        for (let n; (n = walk.nextNode()); ) {
          const at = n.data.indexOf(${JSON.stringify(word ?? '')});
          if (at < 0) continue;
          box = document.createRange();
          box.setStart(n, at);
          box.setEnd(n, at + ${(word ?? '').length});
          break;
        }
        if (box === node) return null;
      }
      const inSight = box.getBoundingClientRect();
      if (inSight.top < 0 || inSight.bottom > innerHeight) node.scrollIntoView({ block: 'center' });
      const r = box.getBoundingClientRect();
      const [x, y] = [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)];
      const on = document.elementFromPoint(x, y);
      if (r.width && on && (node.contains(on) || on.contains(node))) return [x, y];
      node.scrollIntoView({ block: 'center' }); // Out of sight inside of something that scrolls
      return null;
    })()`;
    let last = '';
    return until(`a place to press: ${target}`, () => page(place), (at) => {
      const isStill = !!at && String(at) === last;
      last = String(at);
      return isStill;
    }); // prettier-ignore
  }
  const mouse = (type, [x, y], more = {}) => page.send('Input.dispatchMouseEvent', { type, x, y, ...more });
  async function click(target, { word, button = 'left', modifiers = 0, count = 1 } = {}) {
    const at = await spot(target, word);
    await mouse('mouseMoved', at);
    for (let n = 1; n <= count; n++) {
      const more = { button, modifiers, clickCount: n };
      await mouse('mousePressed', at, { ...more, buttons: button === 'left' ? 1 : 2 });
      await mouse('mouseReleased', at, more);
    }
  }
  // 'Enter', 'j', 'ctrl+k'
  async function key(name) {
    const [last, ...held] = name.split('+').reverse();
    const modifiers = held.reduce((sum, m) => sum | MODIFIERS[m], 0);
    const isLetter = /^[a-z]$/i.test(last);
    const known = KEYS[last] ?? {
      windowsVirtualKeyCode: isLetter || /^\d$/.test(last) ? last.toUpperCase().charCodeAt(0) : 0,
      ...(isLetter && { code: `Key${last.toUpperCase()}` }),
      ...(!(modifiers & 3) && { text: last }),
    };
    await page.send('Input.dispatchKeyEvent', {
      type: known.text ? 'keyDown' : 'rawKeyDown',
      key: last,
      modifiers,
      ...known,
    });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: last, modifiers, ...known, text: undefined });
  }
  const type = (text) => page.send('Input.insertText', { text });
  return {
    click,
    key,
    type,
    menu: (target, more) => click(target, { ...more, button: 'right' }),
    over: async (target, word) => mouse('mouseMoved', await spot(target, word)),
    // Everything in a field is replaced, as somebody does it.
    async write(target, text) {
      await click(target, { count: 3 });
      if (text) await type(text);
      else await key('Backspace');
    },
    // A choice of a list, by its keys: the list of the system is not a part of the page.
    async choose(target, title) {
      const places = `(() => { const s = ${target}; return s ? [s.selectedIndex, [...s.options].findIndex((o) => o.text === ${JSON.stringify(title)})] : [-1, -1]; })()`; // prettier-ignore
      const [from, to] = await until(`the choice ${title}`, () => page(places), (at) => at[1] >= 0); // prettier-ignore
      await page(`${target}.focus()`);
      for (let n = from; n !== to; n += Math.sign(to - from)) await key(to > from ? 'ArrowDown' : 'ArrowUp');
    },
  };
}

/** Opens the page with recordings at one view and shows the first of them: { c1, server, again, ...hands }. */
export async function openFiles(t, [file, ...others], view, { size = [1400, 900], names, state, talk } = {}) {
  const server = await serveInterface(file, others, names, state, talk);
  t.after(server.close);
  const browser = await start(t, { args: [`--window-size=${size}`] });
  const c1 = await browser.open(`${server.url}#${view}`);
  // Another page of the same browser, as somebody finds it on the next day.
  const again = async (at = view) => {
    const page = await browser.open(`${server.url}#${at}`);
    return { c1: page, ...hands(page) };
  };
  return { c1, server, again, ...hands(c1) };
}
/** The same for recordings that are bytes. */
export function openRecording(t, bytes, view, { others = [], ...how } = {}) {
  const folder = folderOf(t);
  const files = [bytes, ...others].map((data, n) => {
    const file = `${folder}/${n}.c1rec`;
    fs.writeFileSync(file, data);
    fs.utimesSync(file, 1_800_000_000 + n, 1_800_000_000 + n); // Kept ones are named by their time
    return file;
  });
  return openFiles(t, files, view, how);
}
