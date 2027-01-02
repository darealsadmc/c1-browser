// Later answers, reads from V8 itself, failed scripts and extensions that act as the page. Our own browser build only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { live } from '../src/live.js';
import { codeOf } from '../src/overview.js';
import { Store } from '../src/store.js';
import { harness } from '../src/verbs.js';
import { testBuild } from '../src/browser.js';

const OURS = testBuild();
const skip = fs.existsSync(OURS) ? false : 'our browser build is not on this computer';

async function visit(t, script, args = []) {
  const told = Promise.withResolvers();
  const site = http.createServer((q, r) => {
    if (q.url.startsWith('/told?')) told.resolve(JSON.parse(decodeURIComponent(q.url.slice(6))));
    r.setHeader('content-type', 'text/html');
    r.end(
      q.url === '/' ? `<!doctype html><link rel=icon href="data:,"><title>m</title><script>${script}</script>` : 'ok',
    );
  });
  await new Promise((ok) => site.listen(0, '127.0.0.1', ok));
  site.unref();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-test-')),
    store = new Store(dir),
    before = process.env.C1_BROWSER;
  process.env.C1_BROWSER = OURS;
  t.after(() => {
    site.close();
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const view = await live(`http://127.0.0.1:${site.address().port}/`, {
    headless: true,
    shields: false,
    store,
    args,
  }).finally(() => {
    if (before === undefined) delete process.env.C1_BROWSER;
    else process.env.C1_BROWSER = before;
  });
  let page;
  try {
    page = await Promise.race([
      told.promise,
      new Promise((_, no) => setTimeout(no, 20000, new Error('the page did not finish')).unref()),
    ]);
    await new Promise((r) => setTimeout(r, 300));
  } finally {
    await view.close();
  }
  const { call } = harness(store),
    take = async (name) => (await call('events', { id: view.instance, kind: 'take', text: name, limit: 500 })).events;
  return {
    page,
    store,
    call,
    take,
    scripts: (await call('scripts', { id: view.instance, limit: 500 })).scripts,
    full: async (e) => (await call('value', { event: e.event, length: 50000 })).value,
  };
}
const tell = `const tell=o=>fetch('/told?'+encodeURIComponent(JSON.stringify(o)));`;

test('answers that arrive later are recorded with what was in them', { skip, timeout: 50000 }, async (t) => {
  const { page, take, full } = await visit(
    t,
    `${tell}(async()=>{
    const ua=await navigator.userAgentData?.getHighEntropyValues(['platformVersion','architecture']);
    const p=await navigator.permissions.query({name:'geolocation'}); let no; try{await navigator.permissions.query({name:'nonsense'})}catch(e){no=e.name}
    // The page breaks its own promise; the recorder must not be fooled into running this.
    let touched=0; const q=navigator.permissions.query({name:'notifications'}); q.then(v=>Object.defineProperty(v,'constructor',{get(){touched++}})); await q; await new Promise(r=>setTimeout(r,50));
    tell({ua,state:p.state,no,touched})})()`,
  );
  const answers = async (n) => (await take(n)).filter((e) => /was (answered|refused)/.test(e.what));
  if (page.ua) {
    const [a] = await answers('getHighEntropyValues');
    assert.deepEqual(JSON.parse(await full(a)), page.ua);
    assert.match(a.who, /:2:\d+$/);
  }
  const q = await answers('Permissions.query');
  assert.ok(
    q.some((e) => /was answered: object PermissionStatus/.test(e.what)),
    JSON.stringify(q),
  );
  assert.ok(q.some((e) => /was refused: object TypeError/.test(e.what)));
  assert.equal(page.touched, 0);
});

test(
  'what V8 itself tells a page is recorded: clock, time zone, language and error stacks',
  { skip, timeout: 50000 },
  async (t) => {
    const { page, take, full } = await visit(
      t,
      `${tell}
    const zone=Intl.DateTimeFormat().resolvedOptions(), before=Date.now(), offset=new Date(before).getTimezoneOffset(), text=new Date(0).toString(), local=new Date(0).toLocaleString();
    function deep(){return new Error('probe').stack} const stack=deep(), after=Date.now(), num=new Intl.NumberFormat().resolvedOptions().locale;
    tell({zone,before,offset,text,local,stack,after,num,native:Function.prototype.toString.call(Date.now),langs:navigator.languages})`,
    );
    const [zone] = await take('Intl.DateTimeFormat.resolvedOptions');
    assert.deepEqual(JSON.parse(await full(zone)), page.zone);
    const clock = await Promise.all((await take('Date.now')).map(full));
    assert.ok(clock.includes(page.before) && clock.includes(page.after));
    assert.equal(await full((await take('Date.getTimezoneOffset'))[0]), page.offset);
    assert.equal(await full((await take('Date.toString'))[0]), page.text);
    assert.equal(await full((await take('Date.toLocaleString'))[0]), page.local);
    const [err] = await take('Error.stack');
    assert.equal(await full(err), page.stack);
    assert.match(err.who, /^deep /);
    assert.equal(JSON.parse(await full((await take('Intl.NumberFormat.resolvedOptions'))[0])).locale, page.num);
    assert.deepEqual(JSON.parse(await full((await take('Navigator.languages'))[0])), page.langs);
    assert.equal(page.native, 'function now() { [native code] }');
  },
);

test('a script with a syntax error is recorded and marked', { skip, timeout: 50000 }, async (t) => {
  const { page, scripts, store } = await visit(
    t,
    `${tell} let a,b,c; try{eval('let let = 1 //one')}catch(e){a=e.name} try{new Function('return ?? //two')}catch(e){b=e.name} try{JSON.parse('{not json')}catch(e){c=e.name}
    document.head.append(Object.assign(document.createElement('script'),{text:'}}} //three'})); tell({a,b,c})`,
  );
  assert.deepEqual(page, { a: 'SyntaxError', b: 'SyntaxError', c: 'SyntaxError' });
  const failed = scripts.filter((s) => s.failed).map((s) => store.get(s.hash).toString());
  for (const w of ['//one', '//two', '//three']) assert.equal(failed.filter((f) => f.includes(w)).length, 1, w);
  assert.ok(!scripts.some((s) => store.get(s.hash).toString() === '{not json'), 'JSON is data, not a script');
  assert.ok(scripts.some((s) => !s.failed));
});

test('an extension that runs code as the page is told apart', { skip, timeout: 50000 }, async (t) => {
  const ext = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-test-ext-'));
  t.after(() => fs.rmSync(ext, { recursive: true, force: true }));
  const each = { matches: ['http://127.0.0.1/*'], run_at: 'document_start' };
  fs.writeFileSync(
    path.join(ext, 'manifest.json'),
    JSON.stringify({
      manifest_version: 3,
      name: 'c1 test',
      version: '1',
      content_scripts: [
        { ...each, js: ['main.js'], world: 'MAIN' },
        { ...each, js: ['own.js'] },
      ],
    }),
  );
  fs.writeFileSync(path.join(ext, 'main.js'), 'window.fromExtension=navigator.hardwareConcurrency//main-world');
  fs.writeFileSync(path.join(ext, 'own.js'), 'navigator.deviceMemory//own-world');
  const { page, scripts, store, take } = await visit(
    t,
    `${tell} tell({got:window.fromExtension,mine:navigator.maxTouchPoints})`,
    [
      `--load-extension=${ext}`,
      `--disable-extensions-except=${ext}`,
      '--disable-features=DisableLoadExtensionCommandLineSwitch',
    ],
  );
  assert.equal(typeof page.got, 'number', 'the extension ran');
  const by = (w) => scripts.filter((s) => store.get(s.hash).toString().includes(w));
  assert.match(by('main-world')[0].extension, /running as the page/);
  assert.match(by('own-world')[0].extension, /c1 test|an extension/);
  assert.ok((await take('Navigator.hardwareConcurrency')).every((e) => e.extension));
  assert.ok((await take('Navigator.maxTouchPoints')).some((e) => !e.extension));
});

test(
  'the sensor map shows what input is listened for, read, how often and by which line',
  { skip, timeout: 50000 },
  async (t) => {
    const { call, store } = await visit(
      t,
      `${tell} const seen=[];
    function onMove(e){seen.push(e.clientX,e.clientY)}
    for(const type of ['mousemove','keydown','touchstart']) addEventListener(type, type==='mousemove'?onMove:e=>seen.push(e.timeStamp));
    document.onwheel=e=>seen.push(e.deltaY); addEventListener('message',()=>{});
    for(let i=0;i<3000;i++) dispatchEvent(new MouseEvent('mousemove',{clientX:i%50,clientY:7}));
    dispatchEvent(new KeyboardEvent('keydown',{key:'a'})); document.dispatchEvent(new WheelEvent('wheel',{deltaY:3})); tell({n:seen.length,y:scrollY})`,
    );
    const {
        pages: [p],
      } = await call('sensors', { id: store.all('SELECT max(id) id FROM instances')[0].id }),
      of = (n) => p.sensors.find((s) => s.sensor === n);
    assert.deepEqual(
      of('mouse').listens.map((l) => l.for),
      ['mousemove'],
    );
    assert.deepEqual(
      of('keyboard').listens.map((l) => l.for),
      ['keydown'],
    );
    assert.deepEqual(
      of('touch').listens.map((l) => l.for),
      ['touchstart'],
    );
    assert.ok(of('scrolling').listens.some((l) => l.for === 'wheel'));
    assert.ok(
      of('scrolling').reads.some((r) => r.field === 'Window.scrollY') &&
        of('scrolling').reads.some((r) => r.field === 'WheelEvent.deltaY'),
    );
    const x = of('mouse').reads.find((r) => r.field === 'MouseEvent.clientX');
    // 50 values, 60 times each: the last one written of each is the 32nd. This way of watching leaves out the rest.
    assert.ok(x.at_least >= 1600 && x.at_least <= 3000, `${x.at_least}`);
    assert.equal(x.values, 50);
    assert.match(x.by[0], /^onMove /);
    assert.equal(of('mouse').reads.find((r) => r.field === 'MouseEvent.clientY').values, 1);
    assert.ok(!JSON.stringify(p).includes('"message"'), 'only input is a sensor');
  },
);

// Pages for the message test: another site in a frame, which Brave runs in another process, and a worker.
async function talk(t) {
  const told = Promise.withResolvers(),
    got = {};
  const files = (other) => ({
    '/': `<!doctype html><link rel=icon href="data:,"><title>m</title><iframe src="${other}/frame"></iframe><script>
      function hello(){document.querySelector('iframe').contentWindow.postMessage({to:'frame',n:1},'*')}
      const w=new Worker('/worker.js'),c=new MessageChannel(),got=[];let same=0;
      const note=x=>{got.push(x);if(got.length===6)fetch('/told?'+encodeURIComponent(JSON.stringify(got)))};
      onmessage=e=>{if(e.data==='ready')hello();else note(e.data)};w.onmessage=e=>note(e.data);c.port1.onmessage=e=>note(e.data);
      w.postMessage('to worker');c.port2.postMessage('one');c.port2.postMessage('two');postMessage('to myself','*');</script>`,
    '/worker.js': `onmessage=function fromPage(e){postMessage({echo:e.data});postMessage('second')}`,
    '/frame': `<!doctype html><script>onmessage=e=>parent.postMessage({answer:e.data.n+1},'*');parent.postMessage('ready','*')</script>`,
  });
  const serve = (host) =>
    new Promise((ok) => {
      const s = http.createServer((q, r) => {
        if (q.url.startsWith('/told?')) told.resolve(JSON.parse(decodeURIComponent(q.url.slice(6))));
        r.setHeader('content-type', q.url.endsWith('.js') ? 'text/javascript' : 'text/html');
        r.end(got.files?.[q.url] ?? 'ok');
      });
      s.unref();
      s.listen(0, '127.0.0.1', () => ok([s, `http://${host}:${s.address().port}`]));
    });
  const [a, page] = await serve('127.0.0.1'),
    [b, other] = await serve('localhost');
  got.files = files(other);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-test-')),
    store = new Store(dir),
    before = process.env.C1_BROWSER;
  process.env.C1_BROWSER = OURS;
  t.after(() => {
    a.close();
    b.close();
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const view = await live(`${page}/`, { headless: true, shields: false, store, args: ['--site-per-process'] }).finally(
    () => {
      if (before === undefined) delete process.env.C1_BROWSER;
      else process.env.C1_BROWSER = before;
    },
  );
  let seen;
  try {
    seen = await Promise.race([
      told.promise,
      new Promise((_, no) => setTimeout(no, 20000, new Error('the page did not finish')).unref()),
    ]);
    await new Promise((r) => setTimeout(r, 300));
  } finally {
    await view.close();
  }
  return {
    seen,
    page,
    other,
    items: store
      .all('SELECT data FROM events')
      .map((r) => JSON.parse(r.data))
      .filter((x) => x.kind === 'message'),
    store,
    id: view.instance,
  };
}
test(
  'a message is followed from the line that sent it to where it arrived, also into a worker and another process',
  { skip, timeout: 50000 },
  async (t) => {
    const { seen, page, other, items, store, id } = await talk(t),
      sent = items.filter((i) => i.how === 'sent'),
      got = items.filter((i) => i.how === 'received');
    assert.deepEqual(
      seen.map((x) => JSON.stringify(x)).sort(),
      ['"one"', '"second"', '"to myself"', '"two"', '{"answer":2}', '{"echo":"to worker"}'].sort(),
    );
    const find = (v) => {
      const g = got.filter((i) => i.value === v);
      assert.equal(g.length, 1, `${v}: ${JSON.stringify(items.map((i) => [i.how, i.name, i.value]))}`);
      return g[0];
    };
    const hello = find('{"to":"frame","n":1}');
    assert.equal(hello.from.who.fn, 'hello');
    assert.equal(hello.url, `${other}/frame`);
    assert.notEqual(hello.mark[0], hello.from.mark[0], 'two processes');
    const answer = find('{"answer":2}');
    assert.equal(answer.from.who.url, `${other}/frame`);
    assert.equal(answer.url, `${page}/`);
    assert.equal(find('"to worker"').worker, `${page}/worker.js`);
    assert.equal(find('{"echo":"to worker"}').from.who.fn, 'fromPage');
    assert.equal(find('"second"').from.who.url, `${page}/worker.js`);
    for (const v of ['"one"', '"two"', '"to myself"', '"ready"']) find(v);
    assert.equal(sent.length, 9);
    assert.equal(got.length, 9);
    const { call } = harness(store);
    assert.equal((await call('events', { id, kind: 'message', text: 'received' })).total, 9);
  },
);

test('an API that returns megabytes does not push other records out', { skip, timeout: 50000 }, async (t) => {
  const { take, store, page } = await visit(
    t,
    `${tell} const b=new OfflineAudioContext(1,16384,44100).createBuffer(1,16384,44100), x=b.getChannelData(0);
    for(let i=1;i<=1500;i++){x[0]=i;b.getChannelData(0)} const last=navigator.hardwareConcurrency; tell({last})`,
  );
  const gaps = store.all('SELECT what, detail FROM gaps');
  assert.ok(!gaps.some((g) => /lost|missing/.test(`${g.what} ${g.detail}`)), JSON.stringify(gaps));
  const read = await take('AudioBuffer.getChannelData');
  assert.equal(store.all("SELECT count(*) n FROM events WHERE data LIKE '%AudioBuffer.getChannelData%'")[0].n, 1501);
  assert.match(JSON.stringify(read.at(-1)), /first part of 65536 bytes/);
  assert.ok(!/first part/.test(JSON.stringify(read[0])));
  assert.match((await take('Navigator.hardwareConcurrency'))[0].what, new RegExp(`${page.last}$`));
});

test(
  'a request names the exact function that sent it and everybody who called it',
  { skip, timeout: 60000 },
  async (t) => {
    const pages = {
      '/': [
        'text/html',
        '<!doctype html><link rel=icon href="data:,"><script src="/wrap.js"></script><script src="/app.js"></script>',
      ],
      '/wrap.js': [
        'text/javascript',
        'const real=fetch;window.fetch=function wrapped(...a){return real.apply(this,a)};',
      ],
      '/app.js': [
        'text/javascript',
        `function report(n){return fetch('/fetched?'+n)}
async function after(){await null;return report(2)}
function old(){const x=new XMLHttpRequest;x.open('GET','/old');x.send()}
function beacon(){navigator.sendBeacon('/beacon','b')}
function image(){new Image().src='/image'}
const other=location.href.replace('127.0.0.1','localhost');
(async()=>{await report(1);await after();old();beacon();image();
 (()=>{fetch('/nameless')})();
 new Function("fetch('/made')")();
 await fetch('/head',{method:'HEAD'});await fetch('/empty');
 await fetch(other+'cross',{method:'PUT',body:'p'}).catch(()=>{});
 const w=new Worker('/w.js');w.onmessage=()=>{new WebSocket('ws://'+location.host+'/socket');fetch('/done')}})()`,
      ],
      '/w.js': ['text/javascript', `async function inWorker(){await fetch('/worker');postMessage(1)}inWorker()`],
    };
    const done = Promise.withResolvers(),
      site = http.createServer((q, r) => {
        const [type, body] = pages[q.url] ?? ['text/plain', 'ok'];
        r.setHeader('content-type', type);
        r.setHeader('access-control-allow-origin', '*');
        r.setHeader('access-control-allow-methods', 'PUT');
        if (q.method === 'OPTIONS' || q.url === '/empty') r.statusCode = 204;
        r.end(r.statusCode === 204 || q.method === 'HEAD' ? undefined : body);
        if (q.url === '/done') done.resolve();
      });
    await new Promise((ok) => site.listen(0, ok));
    site.unref();
    const home = `http://127.0.0.1:${site.address().port}`,
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-test-')),
      store = new Store(dir),
      before = process.env.C1_BROWSER;
    process.env.C1_BROWSER = OURS;
    t.after(() => {
      site.close();
      store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    });
    const view = await live(`${home}/`, { headless: true, shields: false, store }).finally(() => {
      if (before === undefined) delete process.env.C1_BROWSER;
      else process.env.C1_BROWSER = before;
    });
    const sent = (p) =>
      view.items.find(
        (i) =>
          i.kind === 'send' &&
          i.method !== 'OPTIONS' &&
          new URL(i.url).pathname === p.split('?')[0] &&
          i.url.endsWith(p),
      );
    let shown;
    try {
      await Promise.race([
        done.promise,
        new Promise((_, no) => setTimeout(no, 25000, new Error('the page did not finish')).unref()),
      ]);
      for (const end = Date.now() + 10000; !(sent('/fetched?1')?.stack?.length > 1) && Date.now() < end;)
        await new Promise((r) => setTimeout(r, 100));
      shown = await (await fetch(`${view.address}code/${sent('/fetched?1').id}/1`)).json();
      assert.equal((await (await fetch(`${view.address}code/99999999/0`)).json()).error, 'No such place');
      assert.equal(
        (await fetch(`http://${new URL(view.address).host}/code/1/0`)).status,
        404,
        'only with the secret address',
      );
    } finally {
      await view.close();
    }
    const names = (p) => {
      const i = sent(p);
      assert.ok(i, `${p} is missing`);
      return (i.stack ?? []).map((f) => f.fn);
    };
    assert.deepEqual(names('/fetched?1').slice(0, 2), ['wrapped', 'report']);
    assert.deepEqual(names('/fetched?2').slice(0, 3), ['wrapped', 'report', 'after']);
    assert.equal(names('/old')[0], 'old');
    assert.equal(names('/beacon')[0], 'beacon');
    assert.equal(names('/image')[0], 'image');
    assert.equal(names('/worker')[0], 'inWorker');
    assert.equal(names('/nameless')[1], '(no name)');
    assert.ok(names('/socket').length);
    assert.deepEqual(names('/app.js'), [], 'the HTML asked for this one');
    // The highlighted text is exactly the function, and the marked word is the call.
    const [text] = [pages['/app.js'][1]],
      whole = (c) => c.pieces.slice(1, 4).join('');
    assert.ok(shown.exact, JSON.stringify(shown));
    assert.equal(shown.fn, 'report');
    assert.equal(whole(shown), text.split('\n')[0]);
    assert.equal(shown.pieces[2], 'fetch');
    const again = (p) => codeOf(store, view.instance, sent(p));
    assert.equal(whole(again('/old')), text.split('\n')[2]);
    assert.equal(again('/old').pieces[2], 'send');
    assert.equal(whole(codeOf(store, view.instance, sent('/nameless'), 1)), "()=>{fetch('/nameless')}");
    assert.match(whole(codeOf(store, view.instance, sent('/made'), 1)), /fetch\('\/made'\)/);
    // Answers that have no body are not a loss.
    assert.ok(
      view.items.some((i) => i.method === 'OPTIONS'),
      'the browser asked before the cross-site request',
    );
    assert.deepEqual(
      [...view.problems.keys()].filter((p) => /response-body|not understood|live reading: (?!Tracing)/.test(p)),
      [],
    );
    assert.ok(!view.items.some((i) => i.lost));
    const { call } = harness(store),
      [e] = (await call('events', { id: view.instance, kind: 'send', text: '/fetched?1' })).events,
      c = await call('source', { event: e.event, caller: 2 });
    assert.equal(c.function.name, 'report');
    assert.ok(c.here.startsWith("fetch('/fetched?'"));
  },
);
