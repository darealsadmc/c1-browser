// Tabs an agent cannot see well: one that draws nothing, and one that goes out of its sight. With a stand-in for the
// browser; the real one is in test/control.test.js and test/hidden-browser.test.js.
import assert from 'node:assert/strict';
import test from 'node:test';
import { rightsOf } from '../src/channel.js';
import { Control } from '../src/control.js';

const NEVER = new Promise(() => {});
/** `on` is method -> what the browser does; without one it answers with nothing. */
function browser({ hidden = [], ...on }) {
  const handlers = new Set();
  const asked = [];
  const b = {
    asked,
    tabs: [{ targetId: 'a', type: 'page', url: 'http://shop.example/', title: 'Shop' }],
    tell: (method, params, session) => handlers.forEach((h) => h(method, params, session)),
    onEvent: (h) => handlers.add(h),
    async send(method, params) {
      asked.push(method);
      if (method === 'Target.getTargets') return { targetInfos: b.tabs };
      if (method === 'Target.attachToTarget') return { sessionId: 's' };
      return (await on[method]?.(b, params)) ?? {};
    },
  };
  b.control = new Control(
    b,
    rightsOf(() => ({ level: 'act', sites: [], hidden })),
  );
  return b;
}
const sized = (height) => ({
  'Page.getLayoutMetrics': () => ({
    cssContentSize: { width: 800, height },
    cssLayoutViewport: { clientWidth: 800, clientHeight: 600 },
  }),
});
const SIZE = sized(3000);
const seconds = async (job) => {
  const from = performance.now();
  await job();
  return (performance.now() - from) / 1000;
};

test('a tab that draws nothing says so after some seconds, and what to do', async () => {
  let draw;
  const b = browser({ ...SIZE, 'Page.captureScreenshot': () => new Promise((ok) => (draw = ok)) });
  const failing = (how) => () =>
    assert.rejects(b.control.picture(1, how), /Tab 1 drew nothing .* move with how "front"/);
  assert.ok((await seconds(failing())) < 5);
  await failing({ whole: true })();
  const times = (method) => b.asked.filter((m) => m === method).length;
  assert.equal(times('Page.captureScreenshot'), 1, 'the first question still waits, and no second one is put on top');
  assert.equal(times('Target.activateTarget'), 0, 'nobody brings the tab to the front by themselves');

  // It comes to the front, and the old question does not stand in the way.
  draw({ data: 'old' });
  await null;
  const now = b.control.picture(1);
  setTimeout(() => draw({ data: 'new' }), 20);
  assert.equal((await now).picture, 'new');
});

test('a whole page that is not drawn gets its own size back', async () => {
  const b = browser({ ...SIZE, 'Page.captureScreenshot': (_, { clip }) => (clip ? NEVER : { data: 'x' }) });
  await assert.rejects(b.control.picture(1, { whole: true }), /drew nothing/);
  assert.equal(b.asked.at(-1), 'Target.detachFromTarget', 'which is what an agent may send to undo it');
});

test('a whole page gets another size only when it is longer than its window, and that is told', async () => {
  const draws = { 'Page.captureScreenshot': (_, { clip }) => ({ data: clip ? 'whole' : 'part' }) };
  const long = await browser({ ...SIZE, ...draws }).control.picture(1, { whole: true });
  assert.deepEqual([long.picture, /noticed .* resize/.test(long.note)], ['whole', true]);
  const short = await browser({ ...sized(600), ...draws }).control.picture(1, { whole: true });
  assert.deepEqual([short.picture, short.note], ['part', undefined]);
  assert.equal((await browser({ ...SIZE, ...draws }).control.picture(1)).note, undefined);
});
