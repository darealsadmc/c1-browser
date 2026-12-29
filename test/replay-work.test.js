// A replay is over when only such things still happen that nobody would miss: a timer that does nothing. A page that
// calculates, in one long turn or in many short ones, is waited for (#340).
import assert from 'node:assert/strict';
import test from 'node:test';
import { capture } from '../src/capture.js';
import { packTurns } from '../src/order.js';
import { ReplayWork, turnsOfTape } from '../src/replay-work.js';
import { Store } from '../src/store.js';
import { makeTapes } from '../src/tape.js';
import { traceSwitch } from '../src/trace-run.js';
import { serve, skip } from './c1-page.js';

const record = (kind, fields = {}, stream = 1) => ({
  process: 1,
  stream,
  sequence: 0,
  time: 5,
  realm: 1,
  kind,
  fields,
});
const steps = (size) => record('Steps', { value: Buffer.alloc(size) });
const timer = record('Cause', { task: 2, type: 1, name: 'setInterval' });
const turns = (count, stream) => record('Turns', { value: Buffer.from([2, count, 1, 1]) }, stream);

test('what a timer writes counts until the page has run as many turns as in the visit', () => {
  const work = new ReplayWork({ pages: 5, workers: 0 });
  work.take([record('StreamBegin', { type: 'page' }), timer]);
  assert.equal(work.take([turns(3), steps(40)]), true);
  assert.equal(work.take([turns(2)]), true, 'the last ones of the visit');
  assert.equal(work.take([turns(2), steps(40), record('Run'), record('Counts')]), false);
  assert.equal(work.take([record('ApiCall')]), true, 'a page that asks for something is at work');
  assert.equal(work.take([steps(64 * 1024)]), true, 'a turn that goes on for long is work');
});

test('a worker with an endless timer does not stand for the turns of its page', () => {
  const work = new ReplayWork({ pages: 5, workers: 2 });
  work.take([record('StreamBegin', { type: 'page' }), timer, record('StreamBegin', { type: 'worker' }, 2)]);
  work.take([record('Cause', { task: 2, type: 1 }, 2), turns(100, 2), turns(4)]);
  assert.equal(work.take([steps(40)]), true);
  work.take([turns(2)]);
  assert.equal(work.take([steps(40)]), false);
});

test('without the turns of the visit everything counts', () => {
  assert.equal(new ReplayWork(null).take([steps(40)]), true);
});

test('the tape says how many turns there were, without what could not be waited for', () => {
  const order = [['script a', 1], ['not known', 7], ['task b', 300], ['network c', 2], ['script a', 2]]; // prettier-ignore
  const realm = { process: 1, stream: 1, worker: false, url: 'u', path: '0', apis: new Map(), order: packTurns(order) };
  assert.deepEqual(turnsOfTape(makeTapes([realm])), { pages: 303, workers: 0 });
  assert.equal(turnsOfTape(makeTapes([{ ...realm, order: undefined }])), null);
});

// The page is visited, and replayed with every step written down, as payload does it.
const SENDS = "fetch('/result', { method: 'POST', body: 'done' })";
async function traced(t, code) {
  const page = `<!doctype html><title>t</title><link rel=icon href="data:,"><script>${code}</script>`;
  const home = await serve(t, { '/': ['text/html', page], '/result': ['text/plain', 'ok'] });
  const store = Store.temporary();
  t.after(() => store.remove());
  const url = `${home}/`;
  const visit = await capture(store, url, { headless: true });
  const began = Date.now();
  const args = [traceSwitch({ level: 'steps' })];
  const options = { headless: true, args, idle: 4000, soonest: 1000, timeout: 60000, recorded: () => {} };
  const id = await capture(store, url, { ...options, replay: store.instance(visit) });
  const sent = store.all("SELECT * FROM requests WHERE instance=? AND method='POST'", id).length;
  const gaps = store.all('SELECT what FROM gaps WHERE instance=?', id).map((g) => g.what);
  t.diagnostic(`${Date.now() - began} ms`);
  return { sent, gaps, took: Date.now() - began };
}

test('a timer that does nothing does not keep a replay open', { skip, timeout: 120000 }, async (t) => {
  const { sent, gaps, took } = await traced(t, `setInterval(() => { globalThis.x = 1 }, 300); ${SENDS}`);
  assert.deepEqual([sent, gaps], [1, []]);
  assert.ok(took < 15000, `${took} ms`);
});

const TIMER = 'setInterval(() => { globalThis.x = 1 }, 300);';
const LOOP = 'for (let i = 0; i < times; i++) x = (x * 31 + i) | 0;';
test('a page that calculates in one long turn is waited for', { skip, timeout: 120000 }, async (t) => {
  const code = `${TIMER} onload = () => setTimeout(() => { let x = 1; const times = 1.6e7; ${LOOP} globalThis.y = x; ${SENDS}; }, 100);`;
  const { sent, gaps, took } = await traced(t, code);
  assert.ok(took > 6000, `${took} ms: too short to show anything`);
  assert.deepEqual([sent, gaps], [1, []]);
});

test('a page that calculates in many short turns is waited for', { skip, timeout: 120000 }, async (t) => {
  const code = `${TIMER} let x = 1, n = 0; const times = 3000;
    const part = () => { ${LOOP} if (++n < 300) setTimeout(part, 4); else { globalThis.y = x; ${SENDS}; } }; onload = part;`;
  const { sent, gaps } = await traced(t, code);
  assert.deepEqual([sent, gaps], [1, []]);
});
