// What the C1 page can do besides showing: follow a value, compare visits, watch, and stop a page.
import assert from 'node:assert/strict';
import test from 'node:test';
import { serve, skip, start, until } from './c1-page.js';

const page = (script) => [
  'text/html',
  `<!doctype html><title>t</title><link rel=icon href="data:,"><button onclick="again()">x</button><script src="/${script}"></script>`,
];
const SITE = {
  '/': page('a.js'),
  '/a.js': [
    'text/javascript',
    `
async function pack(){
  const data=JSON.stringify({agent:navigator.userAgent,cores:navigator.hardwareConcurrency,screen:screen.width+'x'+screen.height});
  const key=await crypto.subtle.generateKey({name:'AES-GCM',length:128},false,['encrypt']);
  const closed=await crypto.subtle.encrypt({name:'AES-GCM',iv:new Uint8Array(12)},key,new TextEncoder().encode(data));
  return btoa(String.fromCharCode(...new Uint8Array(closed)));
}
async function send(){await fetch('/plain?ua='+encodeURIComponent(navigator.userAgent));await fetch('/closed',{method:'POST',body:JSON.stringify({d:await pack()})})}
send();`,
  ],
  '/s': page('s.js'),
  '/s.js': [
    'text/javascript',
    `
window.steps=[];
function look(secret){const local='kept '+secret;let n=0;steps.push('before');n=navigator.maxTouchPoints;steps.push('after');return local+n}
function again(){return look('word')}`,
  ],
  '/w': [
    'text/html',
    '<!doctype html><title>w</title><link rel=icon href="data:,"><script>new Worker("/w.js").onmessage=e=>document.title=e.data</script>',
  ],
  '/w.js': [
    'text/javascript',
    'let i=setInterval(()=>{const inWorker=41;const n=navigator.hardwareConcurrency;postMessage("ran "+n)},100)',
  ],
  '/plain': ['text/plain', 'ok'],
  '/closed': ['text/plain', 'ok'],
};
const row = (text) =>
  `[...document.querySelectorAll('#view .row')].find(r => r.innerText.includes(${JSON.stringify(text)}))`;
const press = (text) =>
  `[...document.querySelectorAll('button')].find(b => b.textContent === ${JSON.stringify(text)}).click()`;
const textOf = (id) => `document.getElementById('${id}').innerText`;

test('a request says what it holds and which functions packed it', { skip, timeout: 60000 }, async (t) => {
  const home = await serve(t, SITE);
  const browser = await start(t);
  await browser.open(`${home}/`);
  const c1 = await browser.open('chrome://c1/#Network');
  await until(
    'the encrypted request',
    () => c1(`!!${row('closed')}`),
    (x) => x,
  );
  // What a request holds is known once it is finished.
  await until(
    'its answer',
    () => c1(`${row('closed')}.innerText`),
    (s) => /200/.test(s),
  );
  await c1(`${row('closed')}.click()`);
  await c1("[...document.querySelectorAll('.own button')].find(b => b.textContent.startsWith('Values')).click()");
  await until(
    'how it was packed',
    () => c1(textOf('detail')),
    (s) => /Encoded by/.test(s),
  );
  const detail = await c1(textOf('detail'));
  const steps = [...detail.matchAll(/^(\w[\w.]+) (\w+) a\.js:/gm)].map((m) => `${m[1]} in ${m[2]}`);
  assert.deepEqual(steps, [
    'JSON.stringify in pack',
    'TextEncoder.encode in pack',
    'SubtleCrypto.encrypt in pack',
    'Window.btoa in pack',
    'JSON.stringify in send',
  ]);

  await c1(`${row('plain')}.click()`);
  await until(
    'the reading in it',
    () => c1(textOf('detail')),
    (s) => /Navigator\.userAgent/.test(s) && /address ua, as it is/.test(s),
  );
  await c1(press('Overview'));
  await until(
    'the summary',
    () => c1(textOf('view')),
    (s) => /API values found in uploads/.test(s),
  );
});

test('the second visit says what is new', { skip, timeout: 60000 }, async (t) => {
  const site = { ...SITE, '/v': page('v.js'), '/v.js': ['text/javascript', 'navigator.language'] };
  const home = await serve(t, site);
  const browser = await start(t);
  const c1 = await browser.open('chrome://c1/#Overview');
  const visited = await browser.open(`${home}/v`);
  await until(
    'the first visit',
    () => c1('Object.keys(localStorage).length'),
    (n) => n === 1,
  );
  await until(
    'its reading',
    () => c1('localStorage[Object.keys(localStorage)[0]]'),
    (s) => /Navigator\.language/.test(s),
  );
  site['/v.js'] = ['text/javascript', 'navigator.language;navigator.deviceMemory;fetch("/plain")'];
  await visited('location.reload()');
  const text = await until(
    'the comparison',
    () => c1(textOf('view')),
    (s) => /Diff to previous visit/.test(s) && /Navigator\.deviceMemory/.test(s),
  );
  assert.match(text, /~\s+script/);
  await c1(press('Clear visit history'));
  assert.equal(await c1('Object.keys(localStorage).length'), 0);
});

test('a page stops where somebody asked, shows its variables, and goes on', { skip, timeout: 60000 }, async (t) => {
  const home = await serve(t, SITE);
  const browser = await start(t);
  const site = await browser.open(`${home}/s`);
  const c1 = await browser.open('chrome://c1/#API');
  await site('look("first")');
  await until(
    'the reading',
    () => c1(`!!${row('maxTouchPoints')}`),
    (x) => x,
  );
  await c1(`${row('maxTouchPoints')}.click()`);
  await until(
    'the button',
    () => c1(textOf('detail')),
    (s) => /Break on access/.test(s),
  );
  await c1(press('Break on access'));
  await until(
    'the rule in the browser',
    () => c1("import('./platform.js').then(p => p.request('state')).then(s => s.rules)"),
    (s) => s?.includes('maxTouchPoints'),
  );

  await site('steps.length = 0; setTimeout(again, 0); 1');
  await until(
    'the page to stand still',
    () => c1(textOf('stopped')),
    (s) => /paused at/.test(s),
  );
  const during = site('steps.join()');
  await c1("document.querySelector('#stopped button').click()");
  const detail = await until(
    'the variables',
    () => c1(textOf('detail')),
    (s) => /Scope/.test(s),
  );
  assert.match(detail, /secret: "word"/);
  assert.match(detail, /local: "kept word"/);
  assert.match(detail, /look/);
  await c1("document.querySelector('#stopped [title=F8]').click()");
  await until(
    'the page to go on',
    () => site('steps.join()'),
    (s) => s === 'before,after',
  );
  assert.ok(['before', 'before,after'].includes(await during));
  await until(
    'the banner to go away',
    () => c1("document.getElementById('stopped').hidden"),
    (x) => x === true,
  );
});

test(
  'a stopped page goes on by itself when nobody is looking any more, also in a worker',
  { skip, timeout: 90000 },
  async (t) => {
    const home = await serve(t, SITE);
    const browser = await start(t);
    const c1 = await browser.open('chrome://c1/#Breakpoints');
    await c1(
      "import('./platform.js').then(p => p.request('rules/' + encodeURIComponent('{\"stop\":[\"WorkerNavigator.hardwareConcurrency\"]}')))",
    );
    await browser.open(`${home}/w`);
    await until(
      'the worker to stand still',
      () => c1(textOf('stopped')),
      (s) => /paused at/.test(s),
    );
    await c1.close();
    const site = await browser.open(`${home}/w`);
    await until(
      'a worker to run freely',
      () => site('document.title'),
      (s) => /^ran/.test(s),
    );
  },
);

test('a stopped page can be closed', { skip, timeout: 60000 }, async (t) => {
  const home = await serve(t, SITE);
  const browser = await start(t);
  const c1 = await browser.open('chrome://c1/#Breakpoints');
  await c1(
    "import('./platform.js').then(p => p.request('rules/' + encodeURIComponent('{\"stop\":[\"Navigator.maxTouchPoints\"]}')))",
  );
  const site = await browser.open(`${home}/s`);
  await site('setTimeout(again, 0); 1');
  await until(
    'the page to stand still',
    () => c1(textOf('stopped')),
    (s) => /paused at/.test(s),
  );
  await site.close();
  await until(
    'the banner to go away',
    () => c1("document.getElementById('stopped').hidden"),
    (x) => x === true,
  );
  const other = await browser.open(`${home}/`);
  assert.equal(await other('1 + 1'), 2);
});

test('a rule is watched while no C1 page is open', { skip, timeout: 60000 }, async (t) => {
  const home = await serve(t, SITE);
  const browser = await start(t);
  const c1 = await browser.open('chrome://c1/#Breakpoints');
  await until(
    'the form',
    () => c1("!!document.querySelector('form.rule')"),
    (x) => x,
  );
  await c1(
    "document.querySelector('[name=what]').value = 'maxTouch'; document.querySelector('form.rule').requestSubmit()",
  );
  await until(
    'the rule',
    () => c1(textOf('view')),
    (s) => /take\s+maxTouch/.test(s),
  );
  const hidden = async () => (await browser.targets()).find((x) => x.url.endsWith('watch.html'));
  const { targetId } = await until('the watcher', hidden, (x) => x);
  await c1.close();
  const watcher = await browser.attach(targetId);
  await until(
    'the watcher to read',
    () => watcher('window.c1?.steps'),
    (n) => n > 1,
  );
  const site = await browser.open(`${home}/s`);
  await site('again()');
  const [said] = await until(
    'the notice',
    () => watcher('window.c1.said'),
    (l) => Array.isArray(l) && l.length,
  );
  assert.match(said, /^127\.0\.0\.1:\d+ read Navigator\.maxTouchPoints$/);

  assert.ok(!(await browser.targets()).some((x) => x.url.startsWith('chrome://c1/#')), 'no C1 page was open');
  const back = await browser.open('chrome://c1/#Breakpoints');
  await until(
    'what was noticed',
    () => back(textOf('view')),
    (s) => /Navigator\.maxTouchPoints/.test(s),
  );
  await back(press('Remove'));
  await until('the watcher to go', hidden, (x) => !x);
});

test('a page only stops where the conditions fit, and after the uses to skip', { skip, timeout: 60000 }, async (t) => {
  const site = {
    ...SITE,
    '/c': page('c.js'),
    '/c.js': [
      'text/javascript',
      `
window.used=0;
function boring(){for(let i=0;i<50;i++)navigator.maxTouchPoints;used='boring'}
function wanted(){for(let i=0;i<3;i++){navigator.maxTouchPoints;used=i}}`,
    ],
  };
  const home = await serve(t, site);
  const browser = await start(t);
  const visited = await browser.open(`${home}/c`);
  const c1 = await browser.open('chrome://c1/#Breakpoints');
  const rule = async (more) => {
    await c1(
      `import('./platform.js').then(p => p.request('rules/' + encodeURIComponent(JSON.stringify({ stop: [${JSON.stringify({ name: 'Navigator.maxTouchPoints', ...more })}] }))))`,
    );
    await new Promise((r) => setTimeout(r, 500)); // The browser answers before the page's process has the new rules
  };
  const stopped = () => c1("!document.getElementById('stopped').hidden");
  const go = () => c1("document.querySelector('#stopped [title=F8]').click()");

  await rule({ site: 'another.test' });
  await visited('wanted()');
  await rule({ script: '/other.js' });
  await visited('wanted()');
  assert.equal(await visited('used'), 2, 'nothing stopped it');

  await rule({ site: '127.0.0.1', script: '/c.js', function: 'wanted', skip: 2 });
  await visited('boring()');
  assert.equal(await visited('used'), 'boring');
  await visited('setTimeout(wanted, 0); 1');
  await until('the page to stand still', stopped, (x) => x === true);
  await go();
  await until(
    'the end',
    () => visited('used'),
    (n) => n === 2,
  );
  const list = await c1("import('./platform.js').then(p => p.request('state')).then(s => s.rules)");
  assert.match(list, /"skip":2/);
});
