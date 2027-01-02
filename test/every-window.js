// Every window of C1 and every list in it, with a way to open each, for the rules that hold in all of them
// (docs/INTERFACE.md, "What every view must do"). A view of interface/rail.js that has no place here fails the tests.
import fs from 'node:fs';
import http from 'node:http';
import { serveInterface } from '../scripts/interface.js';
import { start, until } from './c1-page.js';
import { growingFile } from './full-visit.js';
import { hands, the } from './hands.js';
import { shop } from './shop.js';
import { folderOf, traceFile } from './vm-loop.js';
import { skip as noHook } from './hook.js';

const chip = (title) => async ({ click }) => click(the('#view .chips button', title)); // prettier-ignore
const list = Array.from({ length: 60 }, (_, n) => `${n + 1}`);

// A VM of 70 instructions, with more registers than fit into a pane.
const ops = [...list.flatMap((n) => [1, n, n]), ...list.slice(0, 40).flatMap((n) => [2, 0, n]), 5, 0];
const LONG_VM = `var C=[${ops}];(function(){var r=[0],p=0,on=1,a,b,out;while(on){switch(C[p++]){
case 1:a=C[p++];r[a]=C[p++];break;case 2:a=C[p++];b=C[p++];r[a]=r[a]+r[b];break;
case 5:out=r[C[p++]];on=0}}return out})()`;

/**
 * { view, name, list, before }: `list` is the selector of the list, or of what scrolls in a window without one;
 * before(tools) does what somebody has to do until it is there. `leads`: a press on a row goes to another view.
 * `isFixed`: its rows do not come from what the site does. `isText`: one text, in which nothing opens.
 */
export const PLACES = [
  { view: 'Overview', list: '[data-grid="groups"]', leads: true, isShort: true },
  { view: 'Overview', name: 'hosts', list: '[data-grid="hosts"]', leads: true },
  // With a cookie open the lists of this view stand below each other, so its height is another one.
  { view: 'Overview', name: 'cookies', list: '[data-grid="cookies"]', isMoved: true },
  { view: 'Network', list: '[data-grid="network"]' },
  { view: 'Scripts', list: '[data-grid="scripts"]' },
  { view: 'Scripts', name: 'functions', list: '[data-grid="functions"]', before: chip('Functions') },
  { view: 'Scripts', name: 'WASM', list: '[data-grid="wasm"]', before: chip('WASM') },
  { view: 'Code', list: '.lines', isFixed: true },
  { view: 'Execution', list: '[data-grid="tree"]' },
  { view: 'Execution', name: 'stacks', list: '[data-grid="stacks"]', before: chip('Stacks') },
  { view: 'Trace', list: '[data-grid="trace"]' },
  { view: 'Timeline', list: '[data-grid="timeline"]' },
  { view: 'VM', list: '[data-grid="vm-program"]', isFixed: true },
  {
    view: 'VM',
    name: 'state',
    list: '[data-grid="vm-state"]',
    isFixed: true,
    isMoved: true, // The pane of a value takes the place under the mouse
    before: async ({ write, key }) => {
      await write(the('.step-bar input'), '99');
      await key('Enter');
    },
  },
  { view: 'API', list: '[data-grid="api"]' },
  { view: 'Fingerprint', list: '[data-grid="questions"]' },
  { view: 'Console', list: '[data-grid="console"]' },
  { view: 'Diff', list: '[data-grid="runs"]', isFixed: true },
  {
    view: 'Search',
    list: '[data-grid="search"]',
    leads: true,
    before: async ({ write }) => write(the('#everywhere'), 'step'),
  },
  {
    view: 'Recordings',
    list: '[data-grid="kept"]',
    leads: true,
    isFixed: true,
    // The sites are read out of the files one after another.
    before: ({ c1 }) => until('the sites', () => c1("document.querySelector('#view').innerText.split('shop.example').length"), (n) => n > 30), // prettier-ignore
  },
  {
    view: 'Chat',
    list: '.talk-log pre',
    isFixed: true,
    isText: true,
    // A conversation opens at its end.
    before: async ({ c1 }) => {
      await until('the end of it', () => c1("document.querySelector('.talk-log')?.scrollTop ?? 0"), (n) => n > 1000); // prettier-ignore
      await c1("document.querySelector('.talk-log').scrollTop = 0");
    },
  },
  {
    view: 'Bytes',
    list: '.byte-result',
    isFixed: true,
    isText: true,
    before: async ({ click, type }) => {
      await click(the('.bytes-tool textarea'));
      await type(Array.from({ length: 300 }, (_, n) => `line ${n} of the value`).join('\n'));
    },
  },
  { view: 'Breakpoints', list: '[data-grid="hits"]' },
  { view: 'Agents', list: '[data-grid="deeds"]' },
];
export const nameOf = ({ view, name }) => (name ? `${view}, ${name}` : view);
export const placeOf = (name) => {
  const place = PLACES.find((p) => nameOf(p) === name);
  if (!place) throw new Error(`no such place: ${name}`);
  return { ...place, skip: place.view === 'VM' && noHook };
};

// The recording is served like the one of a browser that is open; the kept ones are small.
async function serveFull(t, kind) {
  if (kind === 'vm') return { server: await serveInterface(await traceFile(t, LONG_VM)) };
  const folder = folderOf(t);
  if (kind === 'chat') {
    fs.writeFileSync(`${folder}/a.c1rec`, shop());
    const words = [process.execPath, `${import.meta.dirname}/talk-lines.js`];
    return { server: await serveInterface(`${folder}/a.c1rec`, [], {}, {}, words) };
  }
  const kept = list.map((n) => {
    const file = `${folder}/${n}.c1rec`;
    fs.writeFileSync(file, shop());
    fs.utimesSync(file, 1_800_000_000 + Number(n), 1_800_000_000 + Number(n));
    return file;
  });
  const live = growingFile(t, `${folder}/live.c1rec`);
  return { server: await serveInterface(`${folder}/live.c1rec`, kept), live };
}
const get = (url) =>
  new Promise((ok, bad) => {
    http.get(url, (r) => r.resume().on('end', ok)).on('error', bad);
  });

/** Opens one browser. open(place) gives a new page of C1 at that place: { c1, live, ...hands }. */
export async function windows(t, { size = [1400, 900] } = {}) {
  const browser = await start(t, { args: [`--window-size=${size}`] });
  const served = {};
  const open = async (place) => {
    const kind = { VM: 'vm', Chat: 'chat' }[place.view] ?? 'full';
    if (!served[kind]) {
      served[kind] = await serveFull(t, kind);
      t.after(served[kind].server.close);
      const rules = { watch: [{ on: 'take', what: 'get', site: '' }], stop: [] };
      await get(`${served[kind].server.url}rules/${encodeURIComponent(JSON.stringify(rules))}`);
    }
    const { server, live } = served[kind];
    const c1 = await browser.open(`${server.url}#${place.view}`);
    await c1(IN_PAGE);
    const tools = { c1, live, ...hands(c1) };
    if (place.before) await place.before(tools);
    await until(`rows in ${nameOf(place)}`, () => c1(`c1test.count(${JSON.stringify(place.list)})`), (n) => n > 5); // prettier-ignore
    // The view is complete when it does not become longer any more.
    let most = -1;
    const isLong = async () => most === (most = await ask(c1, 'most', place.list)) && (await wait(200), most === (await ask(c1, 'most', place.list))); // prettier-ignore
    await until(`${nameOf(place)} complete`, isLong, Boolean);
    // A card above can still come and move it down, so its rows have to stay where they are for a while.
    const isSeen = async () => {
      if (!(await ask(c1, 'bring', place.list))) return false;
      const places = [];
      for (const ms of [100, 250, 250]) {
        await wait(ms);
        places.push((await ask(c1, 'rows', place.list)).map((r) => r.at).join(' '));
      }
      return new Set(places).size === 1 && places[0].split(' ').length > 5;
    };
    await until(`${nameOf(place)} in sight`, isSeen, Boolean);
    return tools;
  };
  return { open };
}

// What the tests ask the page. Nothing here presses anything: that is done with a mouse and keys.
const IN_PAGE = `window.c1test = (() => {
  const boxOf = (list) => [...document.querySelectorAll('#view ' + list)].find((b) => b.checkVisibility());
  const paneOf = (box) => {
    let pane = box;
    while (pane && pane.id !== 'view' && !(pane.scrollHeight > pane.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(pane).overflowY))) pane = pane.parentElement;
    return pane;
  };
  // One line of a text that is no list counts as a row.
  const linesOf = (pre) => {
    const node = pre.firstChild;
    let at = 0;
    return node.data.split('\\n').map((text) => {
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + text.length);
      at += text.length + 1;
      const box = range.getBoundingClientRect();
      return { text, box, at: [Math.round(box.left + Math.min(60, box.width / 2)), Math.round(box.top + box.height / 2)], isChosen: false };
    });
  };
  const rowsOf = (box) => [...box.children].filter((r) => !r.matches('.none')).sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
  const textOf = (row) => row.innerText.replace(/\\s+/g, ' ').trim();
  // Where a mouse can press on the text of a row without meeting a button in it.
  const spot = (row) => {
    const walk = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    for (let node; (node = walk.nextNode()); ) {
      if (node.data.trim().length < 3 || node.parentElement.closest('button, select, input, a') || getComputedStyle(node.parentElement).userSelect === 'none') continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const { left, right, top, height, width } = range.getBoundingClientRect();
      const x = Math.round(left + Math.min(width * 0.6, 60));
      const y = Math.round(top + height / 2);
      if (row.contains(document.elementFromPoint(x, y)) && right > left) return [x, y];
    }
    return null;
  };
  // What a row says about its state is no part of its name.
  const keyOf = (row) => { const { same, mark, changed, together, ...name } = row.dataset; return JSON.stringify(name); };
  return {
    count: (list) => { const b = boxOf(list); return b ? (b.children.length || b.innerText.split('\\n').length) : 0; },
    // The rows that are wholly in sight: [{ text, at: [x, y], isChosen, key }]. A row keeps its key.
    rows: (list) => {
      const box = boxOf(list);
      if (!box) return [];
      const pane = paneOf(box).getBoundingClientRect();
      const [top, bottom] = [Math.max(0, pane.top), Math.min(innerHeight, pane.bottom)];
      const isIn = (b) => b.top >= top && b.bottom <= bottom;
      if (box.matches('pre')) return linesOf(box).filter((r) => isIn(r.box)).map(({ text, at, isChosen }) => ({ text, at, isChosen, key: text }));
      return rowsOf(box)
        .filter((r) => isIn(r.getBoundingClientRect()))
        .map((r) => ({ text: textOf(r), at: spot(r), isChosen: r.getAttribute('aria-selected') === 'true', key: keyOf(r) }))
        .filter((r) => r.at);
    },
    // Only so that a list under others is in sight before a test begins.
    bring: (list) => {
      const box = boxOf(list);
      const { top } = box.getBoundingClientRect();
      if (top <= innerHeight / 3) return true;
      box.scrollIntoView({ block: 'start' });
      const pane = paneOf(box);
      return box.getBoundingClientRect().top <= innerHeight / 3 || (pane.scrollTop > 0 && pane.scrollTop >= pane.scrollHeight - pane.clientHeight - 1 && box.getBoundingClientRect().top < innerHeight - 200);
    },
    scroll: (list) => { const b = boxOf(list); return b ? paneOf(b).scrollTop : null; },
    most: (list) => { const b = boxOf(list); const p = b && paneOf(b); return p ? p.scrollHeight - p.clientHeight : 0; },
    marked: () => String(getSelection()).length,
    copied: () => {
      const data = new DataTransfer();
      const from = getSelection().anchorNode;
      const isTaken = !(from?.parentElement ?? document.body).dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, cancelable: true, bubbles: true }));
      return isTaken ? data.getData('text/plain') : String(getSelection());
    },
    view: () => decodeURIComponent(location.hash.slice(1)),
    said: () => document.getElementById('detail').hidden ? '' : document.getElementById('detail').innerText.slice(0, 200),
  };
})(); 1`;
/** Asks the page: ask(c1, 'rows', '.lines'). */
export const ask = (c1, name, ...given) => c1(`c1test.${name}(${given.map((g) => JSON.stringify(g)).join()})`);
export const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));

/** The mouse at a place of the window, with everything a real one sends. */
export function mouseOf(c1) {
  const send = (type, [x, y], more) => c1.send('Input.dispatchMouseEvent', { type, x, y, ...more });
  const down = { button: 'left', buttons: 1, clickCount: 1 };
  return {
    async press(at, more) {
      await send('mouseMoved', at);
      await send('mousePressed', at, { ...down, ...more });
      await send('mouseReleased', at, { ...down, buttons: 0, ...more });
    },
    async drag(from, to) {
      await send('mouseMoved', from);
      await send('mousePressed', from, down);
      for (const part of [0.3, 0.6, 1])
        await send('mouseMoved', from.map((v, k) => Math.round(v + (to[k] - v) * part)), down); // prettier-ignore
      await send('mouseReleased', to, { ...down, buttons: 0 });
    },
    wheel: (at, deltaY, deltaX = 0) => send('mouseWheel', at, { deltaX, deltaY }),
  };
}
