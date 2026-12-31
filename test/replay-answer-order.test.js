// The answers of the network come to a replayed page in the order in which they came to the recorded one, whatever the
// page asked for first and whoever asked. Each page here writes down what it hears of, and sends that.
import assert from 'node:assert/strict';
import test from 'node:test';
import { captureQuiet } from '../src/capture.js';
import { tell } from '../src/replay.js';
import { page, site } from './replay-site.js';

const TYPES = { js: 'text/javascript', svg: 'image/svg+xml', html: 'text/html' };
const TEXTS = {
  js: (name) => `globalThis.note?.('${name}'); export {};`,
  svg: () => `<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>`,
  worker: () => `onmessage = ({ data }) => {
    for (const ms of data) fetch('/wait' + ms + 'w').then((r) => r.text()).then(() => postMessage('worker ' + ms));
  };`,
};
// /wait700.js is an answer after 700 ms.
function wait(q, r) {
  const [, ms, kind] = /^\/wait(\d+)\w?\.?(\w*)/.exec(q.url);
  setTimeout(() => {
    r.setHeader('content-type', TYPES[kind] ?? (kind === 'worker' ? TYPES.js : 'text/plain'));
    r.end(TEXTS[kind]?.(`module ${ms}`) ?? `after ${ms}`);
  }, Number(ms));
}
// In two pieces, so that the answer begins long before it ends.
function pieces(q, r) {
  const [begin, end] = q.url.match(/\d+/g).map(Number);
  setTimeout(() => r.write('one'), begin);
  setTimeout(() => r.end('two'), end);
}

const START = (left) => `out.log = []; let left = ${left};
  globalThis.note = (what) => { out.log.push(what); if (!--left) send(); };`;
const FORMS = {
  'fetch without anything between': [
    START(3),
    `for (const ms of [900, 200, 550]) fetch('/wait' + ms).then((r) => r.text()).then(note);`,
    ['after 200', 'after 550', 'after 900'],
  ],
  'XMLHttpRequest and its events': [
    START(3),
    `for (const ms of [800, 500, 150]) {
      const x = new XMLHttpRequest();
      x.open('GET', '/wait' + ms);
      x.onload = () => note('xhr ' + x.responseText);
      x.send();
    }`,
    ['xhr after 150', 'xhr after 500', 'xhr after 800'],
  ],
  'modules and pictures': [
    START(4),
    `import('/wait900.js');
    const picture = new Image();
    picture.onload = () => note('picture');
    picture.src = '/wait650.svg';
    import('/wait400.js');
    fetch('/wait100').then(() => note('fetch'));`,
    ['fetch', 'module 400', 'picture', 'module 900'],
  ],
  'a chain that overtakes a slow answer': [
    START(4),
    `fetch('/wait1000').then(() => note('slow'));
    (async () => {
      for (const ms of [100, 150, 200]) {
        await fetch('/wait' + ms);
        note('step ' + ms);
      }
    })();`,
    ['step 100', 'step 150', 'step 200', 'slow'],
  ],
  'a timer asks for what comes before': [
    START(2),
    `fetch('/wait1200').then(() => note('slow'));
    setTimeout(() => fetch('/wait100').then(() => note('of the timer')), 300);`,
    ['of the timer', 'slow'],
  ],
  'a worker beside its page': [
    START(4),
    `const worker = new Worker('/wait0.worker');
    worker.onmessage = ({ data }) => note(data);
    worker.postMessage([1100, 300]);
    fetch('/wait1500').then(() => note('page 1500'));
    fetch('/wait700').then(() => note('page 700'));`,
    ['worker 300', 'page 700', 'worker 1100', 'page 1500'],
  ],
  'streams and an observer': [
    START(4),
    `const seen = [];
    new PerformanceObserver((list) => {
      for (const { name } of list.getEntries()) {
        const [, ms] = /(?:wait|pieces)(\\d+)$/.exec(name.replace(/-\\d+$/, '')) ?? [];
        if (ms) note('entry ' + ms);
      }
    }).observe({ type: 'resource' });
    fetch('/pieces700-900').then(async (r) => {
      const reader = r.body.getReader();
      while (!(await reader.read()).done);
      note('stream');
    });
    fetch('/wait300').then((r) => r.text()).then(() => note('text'));`,
    ['text', 'entry 300', 'stream', 'entry 700'],
  ],
  'ports of a channel': [
    START(3),
    `const { port1, port2 } = new MessageChannel();
    port1.onmessage = ({ data }) => note(data);
    for (const ms of [850, 450, 50]) fetch('/wait' + ms).then(() => port2.postMessage('port ' + ms));`,
    ['port 50', 'port 450', 'port 850'],
  ],
};

for (const [name, [start, code, order]] of Object.entries(FORMS))
  test(`answers come in the recorded order: ${name}`, { timeout: 90000 }, async (t) => {
    const visit = await site(t, page(start + code), { '/wait': wait, '/pieces': pieces });
    const first = await visit();
    assert.deepEqual([...first.given.log].sort(), [...order].sort());
    assert.deepEqual(first.given.log, order, 'this run shows nothing');
    const again = await visit(first.store.instance(first.id));
    assert.deepEqual(again.given.log, order, tell(again.config.replay).join('\n'));
  });

// Code of the page that ran before an answer had come. Only the engine knows when that has run again (#308).
const TICKS = `let ticks = 0;
  const tick = () => { note('tick'); if (++ticks < 3) setTimeout(tick, 60); };
  setTimeout(tick, 60);`;
const BEHIND = {
  'an observer and a picture': `const names = (list) => list.getEntries().map((e) => e.name.split('/').pop()).join(' ');
    new PerformanceObserver((list) => note('entries ' + names(list))).observe({ type: 'resource', buffered: true });
    new Image().src = '/wait1200.svg';
    fetch('/wait50').then((r) => r.text());
    ${TICKS}`,
  'timers and a fetch': `fetch('/wait1200').then((r) => r.text()).then(note);
    note('begun');
    ${TICKS}`,
  'timers and XMLHttpRequest': `const x = new XMLHttpRequest();
    x.open('GET', '/wait1200');
    x.onload = () => note('xhr');
    x.send();
    note('begun');
    ${TICKS}`,
  'messages of a worker and a module': `import('/wait1200.js');
    const code = "let n = 0; const go = () => { postMessage(n); if (++n < 4) setTimeout(go, 60); }; go();";
    new Worker(URL.createObjectURL(new Blob([code]))).onmessage = ({ data }) => note('worker ' + data);`,
};
for (const [name, code] of Object.entries(BEHIND))
  test(
    `code runs before an answer as it did then: ${name}`,
    { timeout: 90000, todo: 'comes with build 53' },
    async (t) => {
      const visit = await site(t, page(START(5) + code), { '/wait': wait });
      const first = await visit();
      const again = await visit(first.store.instance(first.id));
      assert.deepEqual(again.given.log, first.given.log, tell(again.config.replay).join('\n'));
    },
  );

test(
  'the recorded order has the moment at which an answer let code go on',
  { timeout: 90000, todo: 'comes with build 53' },
  async (t) => {
    const visit = await site(t, page(START(5) + BEHIND['timers and a fetch']), { '/wait': wait });
    const { store, id, turns, given } = await visit();
    const answered = turns.findIndex((what) => what.startsWith('answered Window.fetch from '));
    assert.ok(answered > 0, turns.join('\n'));
    assert.equal(given.log.at(-1), 'after 1200', 'this run shows nothing');
    assert.ok(answered > turns.findLastIndex((what) => what.startsWith('task setTimeout')), turns.join('\n'));
    const again = await visit(store.instance(id));
    const left = again.config.replay.order.filter((thread) => thread.got !== undefined);
    assert.deepEqual(left, []);
  },
);

const quietly = (store, url) => captureQuiet(store, url, { args: ['--headless=new'] });

test('the same for a session that was watched without the debugging interface', { timeout: 90000 }, async (t) => {
  const [start, code, order] = FORMS['a worker beside its page'];
  const visit = await site(t, page(start + code), { '/wait': wait });
  const first = await visit(undefined, quietly);
  assert.deepEqual(first.given.log, order, 'this run shows nothing');
  const again = await visit(first.store.instance(first.id));
  assert.deepEqual(again.given.log, order);
});

test('three hundred answers in a mixed order', { timeout: 90000 }, async (t) => {
  const code = `for (let n = 0; n < 60; n++) (async () => {
    for (let k = 0; k < 5; k++) {
      const name = '/wait' + ((n * 37 + k * 101) % 290) + 'x.txt?' + n + '-' + k;
      if (n % 3) await (await fetch(name)).text();
      else await new Promise((done) => {
        const x = new XMLHttpRequest();
        x.open('GET', name);
        x.onload = done;
        x.send();
      });
      note(n + '-' + k);
    }
  })();`;
  const visit = await site(t, page(START(300) + code), { '/wait': wait });
  const first = await visit();
  const again = await visit(first.store.instance(first.id));
  assert.equal(first.given.log.length, 300);
  assert.notDeepEqual(first.given.log, first.given.log.toSorted(), 'this run shows nothing');
  // Two that came within the same moment can change places: a text is read from an answer after it has come.
  const rows = first.store.all("SELECT url, moments FROM requests WHERE instance=? AND url LIKE '%x.txt?%'", first.id);
  const came = new Map(rows.map((r) => [r.url.split('?')[1], JSON.parse(r.moments)[2]]));
  const times = again.given.log.map((name) => came.get(name));
  const late = times.map((ms, n) => Math.max(...times.slice(0, n + 1)) - ms);
  t.diagnostic(`${late.filter((ms) => ms > 0).length} of 300 changed places, the furthest by ${Math.max(...late)} ms`);
  assert.ok(Math.max(...late) < 10, tell(again.config.replay).join('\n'));
  assert.ok(again.took < first.took + 5000, `${again.took} ms, the visit took ${first.took}`);
});

const orderGaps = ({ store, id }) => store.all("SELECT detail FROM gaps WHERE instance=? AND what='replay-order'", id);

test('an answer that is not asked for again holds nobody up for good, and is told', { timeout: 90000 }, async (t) => {
  const code = `fetch('/wait300').then(() => note('first'));
    fetch('/wait600').then(() => note('second'));`;
  const visit = await site(t, page(START(2) + code), { '/wait': wait });
  const first = await visit();
  const { store, id } = first;
  const [row] = store.all("SELECT * FROM requests WHERE instance=? AND url LIKE '%/wait300'", id);
  const { id: _, ...never } = row;
  store.insert('requests', { ...never, url: `${row.url}/never` });
  const again = await visit(store.instance(id));
  assert.deepEqual(again.given.log, ['first', 'second']);
  assert.match(orderGaps(again)[0]?.detail ?? '', /: 1$/);
  assert.deepEqual(orderGaps(first), []);
});
