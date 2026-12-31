// The API hook in our own browser build: what a page is told must be what the recording says it was told.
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
const LOOP = 1_000_000;
const PAGES = {
  '/': ['text/html', '<!doctype html><title>t</title><body><script src="/a.js"></script>'],
  '/a.js': [
    'text/javascript',
    `const out={};
function ask(){out.cores=navigator.hardwareConcurrency;out.agent=navigator.userAgent;out.width=screen.width;out.ratio=devicePixelRatio}
ask();
const c=document.createElement('canvas'),x=c.getContext('2d');x.font='16px Arial';x.fillText('c1 \\u4e2d',2,20);
out.canvas=c.toDataURL();out.text=x.measureText('mmm').width;
const gl=document.createElement('canvas').getContext('webgl');out.vendor=gl&&gl.getParameter(gl.VENDOR);
out.random=[...crypto.getRandomValues(new Uint8Array(9))];
try{crypto.getRandomValues(new Float32Array(1))}catch(e){out.error=e.name+': '+e.message}
function spin(){let n=0;for(let i=0;i<${LOOP};i++)n+=document.hidden?1:0;return n}
const t=performance.now();spin();out.ms=performance.now()-t;
// What a page could use to notice a hook.
const own=(o,k)=>{const d=Object.getOwnPropertyDescriptor(o,k);return [k,typeof d.value,d.get&&d.get.toString(),d.get&&d.get.name,d.get&&d.get.length,d.enumerable,d.configurable]};
const illegal=f=>{try{f()}catch(e){return e.message+'|'+e.stack.split('\\n').length}};
out.look=JSON.stringify([own(Navigator.prototype,'hardwareConcurrency'),own(Screen.prototype,'width'),own(Document.prototype,'cookie'),HTMLCanvasElement.prototype.toDataURL.toString(),Object.getOwnPropertyNames(navigator),Object.getOwnPropertyNames(Navigator.prototype).join(),Object.getOwnPropertyNames(window).filter(k=>!['c1'].includes(k)).length,illegal(()=>Navigator.prototype.hardwareConcurrency),illegal(()=>Reflect.get(Navigator.prototype,'userAgent',{})),Reflect.ownKeys(HTMLCanvasElement.prototype.toDataURL).join()]);
addEventListener('message',e=>{out.frame=e.data;const w=new Worker('/w.js');w.onmessage=e=>{out.worker=e.data;fetch('/done',{method:'POST',body:JSON.stringify(out)})}});
document.body.append(Object.assign(document.createElement('iframe'),{src:'/frame'}));`,
  ],
  '/frame': ['text/html', `<script>parent.postMessage(navigator.language,'*')</script>`],
  '/w.js': ['text/javascript', `postMessage([navigator.hardwareConcurrency,navigator.platform])`],
};
async function visit(t, record) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-test-')),
    file = path.join(dir, 'run.c1rec'),
    done = Promise.withResolvers();
  const site = http.createServer(async (q, r) => {
    const [type, body] = PAGES[q.url] ?? ['text/plain', 'ok'];
    r.setHeader('content-type', type);
    if (q.url === '/done') {
      const parts = [];
      for await (const p of q) parts.push(p);
      done.resolve(JSON.parse(Buffer.concat(parts)));
    }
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
    b = await launch({ headless: true, record: record && file });
  } finally {
    if (before === undefined) delete process.env.C1_BROWSER;
    else process.env.C1_BROWSER = before;
  }
  const home = `http://127.0.0.1:${site.address().port}`;
  try {
    await b.cdp.send('Target.createTarget', { url: `${home}/` });
    const told = await Promise.race([
      done.promise,
      new Promise((_, no) => setTimeout(no, 40000, new Error('the page did not finish')).unref()),
    ]);
    await b.close();
    return { told, home, ...(record && readRecording(fs.readFileSync(file))) };
  } catch (e) {
    await b.close();
    throw e;
  }
}

test(
  'API reads are recorded with the value the page got, and the page finds nothing changed',
  { skip, timeout: 120000 },
  async (t) => {
    const plain = await visit(t, false),
      { told, home, records, problems } = await visit(t, true);
    assert.deepEqual(problems, []);
    const at = (r) => `${r.process}:${r.stream}`,
      realms = new Map(
        records.filter((r) => r.kind === 'RealmBegin').map((r) => [`${at(r)}:${r.realm}`, r.fields.url]),
      );
    const calls = records
      .filter((r) => r.kind === 'ApiCall')
      .map((r) => ({ ...r.fields, url: realms.get(`${at(r)}:${r.realm}`) ?? '' }))
      .filter((c) => c.url.startsWith(home));
    const get = (api, name, url = `${home}/`) => calls.find((c) => c.api === api && c.name === name && c.url === url);
    assert.equal(get('Navigator', 'get hardwareConcurrency').value, told.cores);
    assert.equal(get('Navigator', 'get userAgent').value, told.agent);
    assert.equal(get('Screen', 'get width').value, told.width);
    assert.equal(get('Window', 'get devicePixelRatio').value, told.ratio);
    assert.deepEqual(
      get('Navigator', 'get hardwareConcurrency').stack.map((f) => f.line),
      [2, 3],
    );
    assert.equal(get('HTMLCanvasElement', 'toDataURL').value, told.canvas);
    const text = get('CanvasRenderingContext2D', 'measureText');
    assert.equal(text.arguments[0].value, 'mmm');
    assert.equal(text.valueKind, 'object TextMetrics');
    assert.equal(get('TextMetrics', 'get width').value, told.text);
    assert.equal(get('CanvasRenderingContext2D', 'fillText').arguments[0].value, 'c1 \u4e2d');
    if (told.vendor)
      assert.deepEqual(
        [
          get('WebGLRenderingContext', 'getParameter').value,
          get('WebGLRenderingContext', 'getParameter').arguments[0].value,
        ],
        [told.vendor, 0x1f00],
      );
    assert.deepEqual([...get('Crypto', 'getRandomValues').arguments[0].value], told.random);
    assert.ok(
      calls.some(
        (c) => c.name === 'getRandomValues' && c.valueKind === 'threw' && c.arguments[0].kind === 'object Float32Array',
      ),
    );
    assert.match(told.error, /^TypeMismatchError/);
    assert.ok(!calls.some((c) => c.name === 'Navigator'), 'objects the browser makes itself are not calls');
    assert.equal(get('Navigator', 'get language', `${home}/frame`).value, told.frame);
    const worker = calls.filter((c) => c.api === 'WorkerNavigator');
    assert.deepEqual(
      ['get hardwareConcurrency', 'get platform'].map((n) => worker.find((c) => c.name === n)?.value),
      told.worker,
    );
    // A loop that V8 optimises must not get past the hook: the last total is the largest power of two that fits.
    assert.equal(
      Math.max(...calls.filter((c) => c.name === 'get hidden').map((c) => c.total)),
      2 ** Math.floor(Math.log2(LOOP)),
    );
    // Same page, not recorded.
    assert.equal(told.look, plain.told.look);
    assert.equal(told.error, plain.told.error);
    assert.equal(told.canvas, plain.told.canvas);
    t.diagnostic(
      `${LOOP.toLocaleString('en')} calls: ${plain.told.ms.toFixed(0)} ms, recorded ${told.ms.toFixed(0)} ms (${(((told.ms - plain.told.ms) * 1e6) / LOOP).toFixed(0)} ns more each); ${calls.length} records`,
    );
  },
);
