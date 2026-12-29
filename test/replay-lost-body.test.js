// Two things a replay needs from the own recording of the engine: the content of a page that went on before Chromium
// was asked for it, and what was read of the plugins, which the shields of Brave make up anew for each replay.
import assert from 'node:assert/strict';
import test from 'node:test';
import { capture } from '../src/capture.js';
import { Store } from '../src/store.js';
import { serve, skip } from './c1-page.js';

const SENDS = (what) => `fetch('/result', { method: 'POST', body: JSON.stringify(${what}) })`;
const page = (code) => [
  'text/html',
  `<!doctype html><title>t</title><link rel=icon href="data:,"><script>${code}</script>`,
];
const AGAIN = `const n = Number(sessionStorage.n ?? 0) + 1;
  sessionStorage.n = n;
  if (n < 2) location.reload();
  else ${SENDS('{ n }')};`;
const PLUGINS = SENDS('[...navigator.plugins].map((p) => p.name)');

async function visits(t, code, how) {
  const home = await serve(t, { '/': page(code), '/result': ['text/plain', 'ok'] });
  const store = Store.temporary();
  t.after(() => store.remove());
  const run = async (more) => {
    const id = await capture(store, `${home}/`, { headless: true, ...how, ...more });
    const sent = store.all("SELECT req_body FROM requests WHERE instance=? AND method='POST'", id);
    const gaps = store.all('SELECT what, detail FROM gaps WHERE instance=?', id);
    const { replay } = JSON.parse(store.instance(id).config);
    return { id, gaps, replay, sent: sent.map((r) => store.get(r.req_body).toString()) };
  };
  const first = await run();
  return { first, again: await run({ replay: store.instance(first.id) }) };
}

test('a page that loads itself again keeps the content of its first load', { skip, timeout: 90_000 }, async (t) => {
  const { first, again } = await visits(t, AGAIN);
  assert.deepEqual(first.sent, ['{"n":2}']);
  const lost = first.gaps.filter((g) => g.what === 'response-body');
  assert.deepEqual(lost, []);
  assert.deepEqual(again.sent, first.sent);
});

test('the report names the plugins when the shields made up others', { skip, timeout: 90_000 }, async (t) => {
  const { first, again } = await visits(t, PLUGINS, { shields: true });
  const isSame = first.sent[0] === again.sent[0];
  t.diagnostic(`the page got ${isSame ? 'the same' : 'other'} names`);
  assert.equal(first.sent.length, 1);
  assert.equal(
    again.replay.others.some((x) => /^Plugin\./.test(x.api)),
    !isSame,
  );
  assert.equal(again.replay.same && !isSame, false);
});
