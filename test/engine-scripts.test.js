// Script recording inside our own browser build. Skipped where there is no such build.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { live } from '../src/live.js';
import { offsetOf } from '../src/overview.js';
import { Store } from '../src/store.js';
import { harness } from '../src/verbs.js';
import { testBuild } from '../src/browser.js';

const OURS = testBuild();
const skip = fs.existsSync(OURS) ? false : 'our browser build is not on this computer';
const WASM = [
  0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 127, 3, 2, 1, 0, 7, 5, 1, 1, 102, 0, 0, 10, 6, 1, 4, 0, 65, 42, 11,
];
const BIG = 3 << 20;
const PAGES = {
  '/': [
    'text/html',
    `<!doctype html><title>t</title>\n<p>x</p>  <script>function inHtml(){return navigator.platform} inHtml()</script><script src="/a.js"></script>`,
  ],
  '/a.js': [
    'text/javascript',
    `// \u4e2d\nfunction maker(){return new Function('return navigator.language')}
maker()(); for(let i=0;i<3;i++) eval('navigator.maxTouchPoints //same');
(0,eval)('function named(){return screen.colorDepth} named()\\n//# sourceURL=pretend.js');
const m=new WebAssembly.Instance(new WebAssembly.Module(new Uint8Array(${JSON.stringify(WASM)}))); if(m.exports.f()!==42)throw 1;
new Worker(URL.createObjectURL(new Blob(['function inWorker(){return navigator.hardwareConcurrency} inWorker()'])));
// Ways to run code without a file. None may look like code from outside the page.
setTimeout('screen.pixelDepth//timer',0); document.head.append(Object.assign(document.createElement('script'),{text:'screen.pixelDepth//text'}));
document.head.append(Object.assign(document.createElement('script'),{type:'module',text:'screen.pixelDepth//module'}));
document.body.insertAdjacentHTML('beforeend','<a id=j href="javascript:void(screen.pixelDepth//link%0A)">x</a><img src=x: onerror="screen.pixelDepth//handler"><iframe srcdoc="<script>screen.pixelDepth//srcdoc</script>"></iframe>'); j.click();
const o=document.body.appendChild(document.createElement('iframe')); o.contentWindow.eval('screen.pixelDepth//other'); o.contentDocument.write('<script>screen.pixelDepth//written</script>');
document.head.append(Object.assign(document.createElement('script'),{src:'/big.js',onload(){setTimeout(()=>fetch('/done'),300)}}))`,
  ],
  '/big.js': ['text/javascript', `var big='${'x'.repeat(BIG)}'`],
};

test('a place in a file is found in the text of a script', () => {
  assert.equal(offsetOf('ab\r\ncd\u2028ef', { line: 3, column: 2 }), 8);
  assert.equal(offsetOf('f()', { line: 5, column: 12 }, { line: 4, col: 10 }), 1);
  assert.equal(offsetOf('f()\ng()', { line: 6, column: 1 }, { line: 4, col: 10 }), 4);
  assert.equal(offsetOf('f()', { line: 2, column: 1 }), null);
  assert.equal(offsetOf('f()', { line: 1, column: 1 }, { line: 4 }), null);
});

test(
  'every script is recorded with its full text, its maker and its function names',
  { skip, timeout: 60000 },
  async () => {
    const site = http.createServer((q, r) => {
      const [type, body] = PAGES[q.url] ?? ['text/plain', 'ok'];
      r.setHeader('content-type', `${type}; charset=utf-8`);
      r.end(body);
    });
    await new Promise((ok) => site.listen(0, '127.0.0.1', ok));
    site.unref();
    const home = `http://127.0.0.1:${site.address().port}`,
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-test-')),
      store = new Store(dir),
      before = process.env.C1_BROWSER;
    process.env.C1_BROWSER = OURS;
    const view = await live(`${home}/`, { headless: true, store }).finally(() => {
      if (before === undefined) delete process.env.C1_BROWSER;
      else process.env.C1_BROWSER = before;
    });
    try {
      const until = Date.now() + 15000,
        seen = () =>
          view.items.some((i) => i.url === `${home}/done`) &&
          view.items.some((i) => i.name === 'WorkerNavigator.hardwareConcurrency');
      while (!seen() && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
      await view.close();
      const { call } = harness(store),
        all = (await call('scripts', { id: view.instance, limit: 500 })).scripts,
        text = (s) => store.get(s.hash).toString('utf8');
      const one = (f) => {
        const l = all.filter(f);
        assert.equal(l.length, 1, `${f}: ${l.length}`);
        return l[0];
      };
      assert.deepEqual(
        (await call('overview', { id: view.instance })).gaps.filter((g) => /lost|damaged|missing part/.test(g.detail)),
        [],
      );
      assert.equal(text(one((s) => s.url === `${home}/a.js`)), PAGES['/a.js'][1]);
      assert.equal(text(one((s) => s.url === `${home}/big.js`)), PAGES['/big.js'][1]);
      assert.equal(
        text(one((s) => s.url === `${home}/` && text(s).includes('inHtml'))),
        'function inHtml(){return navigator.platform} inHtml()',
      );
      const made = one((s) => s.kind === 'eval' && text(s).includes('navigator.language'));
      assert.match(made.made_by, /^maker http.*a\.js:2:/);
      one((s) => s.kind === 'eval' && text(s).includes('//same'));
      one((s) => s.kind === 'eval' && s.url === 'pretend.js');
      assert.deepEqual([...store.get(one((s) => s.kind === 'wasm').hash)], WASM);
      assert.match(text(one((s) => s.kind === 'blob')), /inWorker/);
      // Code from outside the page is told apart, and a page cannot pass its own off as that.
      for (const way of ['timer', 'text', 'module', 'link', 'handler', 'srcdoc', 'other', 'written'])
        for (const s of all.filter((s) => new RegExp(`pixelDepth//${way}`).test(text(s)) && text(s).length < 200))
          assert.ok(!s.extension, `${way} ${JSON.stringify(s)}`);
      const ways = ['timer', 'text', 'module', 'link', 'handler', 'srcdoc', 'other', 'written'].filter(
        (w) => !all.some((s) => text(s).includes(`pixelDepth//${w}`) && text(s).length < 200),
      );
      assert.deepEqual(ways, []);
      assert.ok(
        all.some((s) => /, inside the page$/.test(s.extension) && text(s).includes('scriptletGlobals')),
        'what Shields put into the page',
      );
      // From a read straight to the code that did it.
      for (const [api, fn, code] of [
        ['Navigator.platform', 'inHtml', 'platform}'],
        ['Screen.colorDepth', 'named', 'colorDepth}'],
        ['WorkerNavigator.hardwareConcurrency', 'inWorker', 'hardwareConcurrency}'],
      ]) {
        const e = (await call('events', { id: view.instance, kind: 'take', text: api })).events[0],
          c = await call('source', { event: e.event });
        assert.ok(e.who.startsWith(`${fn} `), e.who);
        assert.ok(c.here.startsWith(code), JSON.stringify(c));
        assert.ok(!e.extension);
      }
      const lang = (await call('events', { id: view.instance, kind: 'take', text: 'Navigator.language ' })).events[0];
      assert.ok(
        (await call('source', { event: lang.event, caller: 2 })).here.startsWith('maker()()') ||
          (await call('source', { event: lang.event, caller: 2 })).before.endsWith('maker()'),
      );
      const sent = (await call('events', { id: view.instance, kind: 'send', text: '/done' })).events[0];
      assert.ok((await call('source', { event: sent.event })).here.startsWith("fetch('/done')"));
    } finally {
      await view.close();
      site.close();
      store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
);
