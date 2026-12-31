// The C++ recorder inside our own browser build. Skipped where there is no such build.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { launch, testBuild } from '../src/browser.js';
import { readRecording } from '../src/recording.js';

const OURS = testBuild();
const skip = fs.existsSync(OURS) ? false : 'our browser build is not on this computer';
const PAGES = {
  '/': ['text/html', '<!doctype html><title>t</title><script src="/a.js"></script>'],
  '/a.js': [
    'text/javascript',
    `function setIt(v){document.cookie=v}
function deep(n){return n?deep(n-1):setIt('deep=1')}
(async()=>{
setIt('plain=1; path=/');
setIt('odd=\\ud800\\u4e2d');
eval("setIt('fromeval=1')\\n//# sourceURL=made-up.js");
deep(200);
setIt('big='+'x'.repeat(3000));
await cookieStore.set({name:'store',value:'v2',path:'/x/',expires:1900000000000}).catch(()=>{});
await cookieStore.delete('store');
await cookieStore.delete({name:'other',path:'/x/'});
document.body.append(Object.assign(document.createElement('iframe'),{src:'/frame'}));
})()`,
  ],
  '/frame': ['text/html', `<script>document.cookie='inframe=1';fetch('/done')</script>`],
};
async function record(t, extra, visit) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-test-')),
    file = path.join(dir, 'run.c1rec'),
    done = Promise.withResolvers();
  const site = http.createServer((q, r) => {
    const [type, body] = PAGES[q.url] ?? ['text/plain', 'ok'];
    if (q.url === '/done') done.resolve();
    r.setHeader('content-type', type);
    r.end(body);
  });
  await new Promise((ok) => site.listen(0, '127.0.0.1', ok));
  site.unref();
  t.after(() => {
    site.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const before = process.env.C1_BROWSER;
  process.env.C1_BROWSER = OURS;
  let b;
  try {
    b = await launch({ headless: true, args: extra(file) });
  } finally {
    if (before === undefined) delete process.env.C1_BROWSER;
    else process.env.C1_BROWSER = before;
  }
  try {
    const home = `http://127.0.0.1:${site.address().port}`,
      { targetId } = await b.cdp.send('Target.createTarget', { url: `${home}/` });
    await Promise.race([
      done.promise,
      new Promise((_, no) => setTimeout(no, 20000, new Error('the page did not finish')).unref()),
    ]);
    await visit?.(b, targetId, home);
    return { file, home, close: () => b.close() };
  } catch (e) {
    await b.close();
    throw e;
  }
}

test(
  'every cookie a script writes is recorded with its exact value and caller',
  { skip, timeout: 60000 },
  async (t) => {
    const { file, home, close } = await record(t, (f) => [`--c1-record=${f}`]);
    await close();
    const { records, problems } = readRecording(fs.readFileSync(file));
    assert.deepEqual(problems, []);
    const scripts = new Map(
      records
        .filter((r) => r.kind === 'ScriptSeen' || r.kind === 'ScriptCompiled')
        .map((r) => [`${r.process}:${r.stream}:${r.fields.script}`, r.fields.url || r.fields.name]),
    );
    const realms = new Map(
      records.filter((r) => r.kind === 'RealmBegin').map((r) => [`${r.process}:${r.stream}:${r.realm}`, r.fields.url]),
    );
    const writes = records.filter(
      (r) => r.kind === 'CookieWrite' && realms.get(`${r.process}:${r.stream}:${r.realm}`)?.startsWith(home),
    );
    const url = (w, n = 0) => scripts.get(`${w.process}:${w.stream}:${w.fields.stack[n].script}`);
    const [plain, odd, evaled, deep, big, set, del, del2, framed] = writes;
    assert.equal(writes.length, 9);
    assert.equal(plain.fields.value, 'plain=1; path=/');
    assert.equal(plain.fields.api, 'document.cookie');
    assert.equal(plain.fields.result, 1);
    assert.equal(url(plain), `${home}/a.js`);
    assert.deepEqual(
      plain.fields.stack.map((f) => f.line),
      [1, 4, 13],
    );
    assert.equal(odd.fields.value, 'odd=\uD800\u4e2d');
    assert.equal(url(evaled, 1), 'made-up.js');
    assert.equal(deep.fields.stack.length, 64);
    assert.equal(deep.fields.count, 65); // more frames than are kept, and it says so
    assert.equal(big.fields.value, `big=${'x'.repeat(3000)}`);
    assert.deepEqual(
      [set.fields.api, set.fields.name, set.fields.value, set.fields.path, set.fields.expires],
      ['cookieStore.set', 'store', 'v2', '/x/', 1900000000000],
    );
    assert.deepEqual([del.fields.api, del.fields.name], ['cookieStore.delete', 'store']);
    assert.deepEqual([del2.fields.name, del2.fields.path], ['other', '/x/']);
    assert.equal(realms.get(`${framed.process}:${framed.stream}:${framed.realm}`), `${home}/frame`);
    assert.notEqual(framed.realm, plain.realm);
  },
);
test(
  'records survive a page process that is killed, and an old recording is never overwritten',
  { skip, timeout: 60000 },
  async (t) => {
    const { file, close } = await record(
      t,
      (f) => [`--c1-record=${f}`],
      async (b, targetId) => {
        const { sessionId } = await b.cdp.send('Target.attachToTarget', { targetId, flatten: true });
        // Written and killed at once, well inside the time between two reads of the ring.
        b.cdp.send('Runtime.evaluate', { expression: "document.cookie='last=1'" }, sessionId).catch(() => {});
        b.cdp.send('Page.crash', {}, sessionId).catch(() => {}); // Never answered: the process that would answer is gone.
      },
    );
    try {
      // The browser is still open, so only the dead page process can have ended its ring.
      const kinds = () => readRecording(fs.readFileSync(file)).records,
        last = (r) => r.kind === 'CookieWrite' && r.fields.value === 'last=1',
        end = Date.now() + 15000;
      const ended = () => {
        const all = kinds(),
          w = all.find(last);
        return w && all.find((r) => r.kind === 'RingEnd' && r.process === w.process);
      };
      while (!ended() && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
      assert.equal(ended()?.fields.result, 1);
    } finally {
      await close();
    }
    const size = fs.statSync(file).size,
      again = await record(t, () => [`--c1-record=${file}`]);
    await again.close();
    assert.equal(fs.statSync(file).size, size);
  },
);
test('without the switch nothing is recorded', { skip, timeout: 60000 }, async (t) => {
  const { file, close } = await record(t, () => []);
  await close();
  assert.ok(!fs.existsSync(file));
});
