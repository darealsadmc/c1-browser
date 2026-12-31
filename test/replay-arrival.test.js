// Answers of the network come at another moment in a replay: at once, or later when they are large. The page's code has
// to start in the recorded order all the same. Local pages only. Each page is the smallest one that shows its fault.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { capture } from '../src/capture.js';
import { Cdp } from '../src/cdp.js';
import { tell } from '../src/replay.js';
import { Store } from '../src/store.js';

const BUILD = 'needs build 52';
const sleep = (ms) =>
  new Promise((r) => {
    setTimeout(r, ms);
  });

// Every page writes down what happened, and sends it when `left` things have come to an end.
const page = (left, code) => `<!doctype html><title>arrival</title><script>
const log = [];
let left = ${left};
const note = (what) => { log.push(what); };
const done = () => { if (!--left) fetch('/result', { method: 'POST', body: JSON.stringify(log) }); };
const load = (src) => { document.head.append(Object.assign(document.createElement('script'), { src, onload: done })); };
${code}</script>`;
const script = (name) => `note('${name}');`;

// How much later than asked for an answer reaches the replaying browser, by path. A large answer takes long by itself,
// but not equally long on every computer.
async function delayed(late, run) {
  const { send } = Cdp.prototype;
  const waits = new Map();
  Cdp.prototype.send = async function (method, params, ...rest) {
    if (method === 'Fetch.fulfillRequest') await sleep(waits.get(params.requestId) ?? 0);
    return send.call(this, method, params, ...rest);
  };
  const { onEvent } = Cdp.prototype;
  Cdp.prototype.onEvent = function (heard) {
    return onEvent.call(this, (method, params, session) => {
      if (method === 'Fetch.requestPaused')
        waits.set(params.requestId, late[new URL(params.request.url).pathname] ?? 0);
      return heard(method, params, session);
    });
  };
  try {
    return await run();
  } finally {
    Object.assign(Cdp.prototype, { send, onEvent });
  }
}

// `site`: path -> [what the server answers, after how many ms]. Gives what the page wrote down then and in the replay.
async function twice(t, site, late = {}) {
  const server = http.createServer(async (q, r) => {
    const [body, wait] = site[q.url] ?? ['', 0];
    await sleep(wait);
    const isPage = /^\/$|\.html$/.test(q.url);
    const type = isPage ? 'text/html' : q.url.endsWith('.svg') ? 'image/svg+xml' : 'text/javascript';
    r.setHeader('content-type', type);
    r.end(body);
  });
  await new Promise((r) => {
    server.listen(0, '127.0.0.1', r);
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-test-'));
  const store = new Store(dir);
  t.after(() => {
    server.close();
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const visit = async (replay) => {
    const url = `http://127.0.0.1:${server.address().port}/`;
    const id = await capture(store, url, { headless: true, idle: 3500, timeout: 20000, replay });
    const [r] = store.all("SELECT req_body FROM requests WHERE instance=? AND method='POST'", id);
    assert.ok(r, 'the page sent its result');
    return { id, log: JSON.parse(store.get(r.req_body)), config: JSON.parse(store.instance(id).config) };
  };
  const first = await visit();
  if (!first.config.exact && !process.env.C1_BROWSER) {
    t.skip('this browser does not keep answers');
    return null;
  }
  const again = await delayed(late, () => visit(store.instance(first.id)));
  return { recorded: first.log, replayed: again.log, report: tell(again.config.replay).join('\n') };
}
function same(runs, order) {
  if (!runs) return;
  if (order)
    assert.deepEqual(
      runs.recorded.filter((what) => order.includes(what)),
      order,
      'this run shows nothing',
    );
  assert.deepEqual(runs.replayed, runs.recorded, runs.report);
}

test('scripts run in the order their answers came', { timeout: 90000 }, async (t) => {
  const site = {
    '/': [page(3, `['/a.js', '/b.js', '/c.js'].forEach(load);`), 0],
    '/a.js': [script('a'), 900],
    '/b.js': [script('b'), 100],
    '/c.js': [script('c'), 500],
  };
  same(await twice(t, site), ['b', 'c', 'a']);
});

test('as many redraws come before a script as then', { timeout: 90000, todo: BUILD }, async (t) => {
  const code = `load('/a.js');
    const redraw = () => { if (window.ran) return done(); note('redraw'); requestAnimationFrame(redraw); };
    requestAnimationFrame(redraw);`;
  const runs = await twice(t, { '/': [page(2, code), 0], '/a.js': [`${script('a')} ran = true;`, 2500] });
  if (runs) assert.equal(runs.recorded[0], 'redraw', 'this run shows nothing');
  same(runs);
});

// The script came long before the timer. In the replay it comes after it: by half a second, or by more than the second
// that turn_order.cc waits.
const TIMERS = `load('/a.js'); setTimeout(() => { note('t'); done(); }, 2500);`;

test('a timer waits for a script that comes later than the patience', { timeout: 90000, todo: BUILD }, async (t) => {
  const site = { '/': [page(2, `note(Date.now()); ${TIMERS}`), 0], '/a.js': [script('a'), 100] };
  same(await twice(t, site, { '/a.js': 6000 }), ['a', 't']);
});

test('the order is kept before the page asks for its first answer', { timeout: 90000, todo: BUILD }, async (t) => {
  const site = { '/': [page(2, TIMERS), 0], '/a.js': [script('a'), 100] };
  same(await twice(t, site, { '/a.js': 3000 }), ['a', 't']);
});

// The picture came long after the script and after some timers. In the replay both answers are there at once.
const PICTURE = `const names = (list) => list.getEntries().map((e) => new URL(e.name).pathname).join(' ');
  new PerformanceObserver((list) => note('entries ' + names(list))).observe({ type: 'resource', buffered: true });
  const image = Object.assign(new Image(), { src: '/i.svg', onload: () => { note('loaded'); done(); } });
  load('/a.js');
  let ticks = 0;
  const tick = () => { note('tick ' + image.complete); if (++ticks < 5) setTimeout(tick, 100); else done(); };
  setTimeout(tick, 300);`;
const HELD = { timeout: 90000, todo: 'comes with build 53' };
const PIXEL = '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>';

test('a picture is not there before the code that ran before it', HELD, async (t) => {
  const site = { '/': [page(3, PICTURE), 0], '/a.js': [script('a'), 50], '/i.svg': [PIXEL, 1500] };
  const runs = await twice(t, site);
  if (runs) assert.equal(runs.recorded.filter((what) => what === 'tick false').length, 5, 'this run shows nothing');
  same(runs);
});

test('a picture that never came again does not hold up the page', { timeout: 90000 }, async (t) => {
  const site = { '/': [page(3, PICTURE), 0], '/a.js': [script('a'), 50], '/i.svg': [PIXEL, 1500] };
  const runs = await twice(t, site, { '/i.svg': 4000 });
  if (runs) assert.equal(runs.replayed.filter((what) => what.startsWith('tick')).length, 5, runs.report);
});

// Nothing here asks for an answer, and no code of the page runs before the first of the scripts is there.
test(
  'the order is kept where the first turn of the page is a script that was loaded',
  { timeout: 90000 },
  async (t) => {
    const note = (name) => `(window.log ??= []).push('${name}');
    if (log.length === 2) fetch('/result', { method: 'POST', body: JSON.stringify(log) });`;
    const site = {
      '/': [
        '<!doctype html><title>arrival</title><script async src=/a.js></script><script async src=/b.js></script>',
        0,
      ],
      '/a.js': [note('a'), 100],
      '/b.js': [note('b'), 1200],
    };
    same(await twice(t, site, { '/a.js': 1800 }), ['a', 'b']);
  },
);

test('the order is kept in a frame that asks for no answer', { timeout: 90000, todo: BUILD }, async (t) => {
  const site = {
    '/': ['<!doctype html><title>arrival</title><iframe src=/frame.html></iframe>', 0],
    '/frame.html': [page(2, TIMERS), 0],
    '/a.js': [script('a'), 100],
  };
  same(await twice(t, site, { '/a.js': 3000 }), ['a', 't']);
});
