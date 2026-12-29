// The versions and flags of a browser that C1 opens, in a capture, a replay and a trace of it.
import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { buildOf, RECORDED, TRACED } from '../src/build.js';
import { capture } from '../src/capture.js';
import { tell } from '../src/replay.js';
import { Store } from '../src/store.js';
import { traceRun } from '../src/trace-run.js';
import { skip } from './c1-page.js';

const CODE = `
function twice(x) { return x * 2; }
fetch('/result', { method: 'POST', body: String(twice(screen.width)) });
`;
const PAGE = `<!doctype html><title>t</title><script>${CODE}</script>`;

test('a capture, its replay and its trace say in which browser they ran', { skip, timeout: 200_000 }, async (t) => {
  const store = Store.temporary();
  const server = http.createServer((q, r) => {
    r.setHeader('content-type', q.url === '/' ? 'text/html' : 'text/plain');
    r.end(q.url === '/' ? PAGE : 'ok');
  });
  await new Promise((r) => {
    server.listen(0, '127.0.0.1', r);
  });
  t.after(() => {
    server.close();
    store.remove();
  });
  const how = { headless: true, idle: 1000 };
  const url = `http://127.0.0.1:${server.address().port}/`;
  const first = await capture(store, url, how);
  const build = buildOf(store.instance(first));
  assert.match(build.v8, /^\d+\.\d+\.\d+/);
  assert.match(build.chrome, /^\d+\.\d+\.\d+\.\d+$/);
  assert.deepEqual(build.flags, RECORDED.toSorted());
  t.diagnostic(`brave ${build.brave}`);

  const again = await capture(store, url, { ...how, replay: store.instance(first) });
  const { replay } = JSON.parse(store.instance(again).config);
  assert.doesNotMatch(tell(replay)[0], /browser|flags/);

  const traced = await traceRun(store, first, { level: 'steps', parts: [{ source: CODE }], megabytes: 4 });
  for (const flag of TRACED) assert.ok(traced.replay.builds.replayed.flags.includes(flag), flag);
  assert.match(tell(traced.replay)[0], /^Other flags of V8, /);
});
