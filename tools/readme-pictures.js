// Takes the screenshots of README.md with our own browser, for the light and the dark theme:
//   node tools/readme-pictures.js [name ...]
// They show a page made for this, on names that belong to nobody, so no recording of a real site gets into the project.
// The page also gets made-up answers about the browser: everybody can read a request in a screenshot, base64 included.
// Needs C1_BROWSER (our build) and C1_HOOK (the V8 test program).
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { serveInterface } from '../scripts/interface.js';
import { keepTrace } from '../src/vm-recording.js';
import { start, until } from '../test/c1-page.js';

const ROOT = path.join(import.meta.dirname, '..');
const OUT = path.join(ROOT, 'docs/media');
const SIZE = { width: 1440, height: 860, deviceScaleFactor: 1.5, mobile: false };

const vm = fs.readFileSync(path.join(ROOT, 'bench/others/js-virtualizer/fnv.js'), 'utf8');
const GUARD = `${vm}
async function collect() {
  const canvas = document.createElement('canvas');
  const pen = canvas.getContext('2d');
  // Whole rectangles only: text or curves would show the fonts and the graphics card of whoever takes the pictures.
  for (let n = 0; n < 9; n++) { pen.fillStyle = n % 2 ? '#59d6b0' : '#ffb454'; pen.fillRect(20 + n * 28, 130 - n * 12, 20, n * 12 + 10); }
  const facts = {
    agent: navigator.userAgent, languages: navigator.languages, cores: navigator.hardwareConcurrency,
    zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    screen: [screen.width, screen.height, devicePixelRatio], picture: canvas.toDataURL(),
    touch: navigator.maxTouchPoints,
  };
  const seal = f(JSON.stringify(facts).slice(0, 64));
  sessionStorage.setItem('guard', String(seal));
  await fetch('http://guard.example/v1/verify', { method: 'POST', body: JSON.stringify({ seal, facts: btoa(JSON.stringify(facts)) }) });
}
collect();
setInterval(() => fetch('http://guard.example/v1/beat?t=' + Math.round(performance.now())), 900);
document.addEventListener('mousemove', () => {}); document.addEventListener('keydown', () => {});`;
const APP = `localStorage.setItem('visits', String(1 + Number(localStorage.getItem('visits') || 0)));
document.cookie = 'cart=3; path=/';
fetch('/api/cart').then((r) => r.json()).then((cart) => { document.title = cart.items + ' items'; });
fetch('/api/prices?currency=EUR');
new Worker('/price-worker.js').postMessage({ items: [12, 30, 7] });`;
const SITE = {
  '/': [
    'text/html',
    '<!doctype html><title>Demo shop</title><link rel=icon href="data:,"><link rel=stylesheet href="/shop.css"><h1>Demo shop</h1><script src="/app.js"></script><script src="http://guard.example/v1/guard.js"></script>',
  ],
  '/shop.css': ['text/css', 'body { font: 16px sans-serif; margin: 40px }'],
  '/app.js': ['text/javascript', APP],
  '/price-worker.js': [
    'text/javascript',
    'onmessage = (e) => postMessage(e.data.items.reduce((a, b) => a + b, 0) * 2);',
  ],
  '/v1/guard.js': ['text/javascript', GUARD],
  '/api/cart': ['application/json', '{"items":3,"total":49}'],
  '/api/prices': ['application/json', '{"EUR":[12,30,7]}'],
  '/v1/verify': ['application/json', '{"ok":true}'],
};

const MADE_UP = {
  agent:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36',
  zone: 'UTC',
  cores: 8,
  screen: [1920, 1080, 1],
};
async function giveMadeUp(page) {
  // To a site Brave says the next usual size above the window, so the window is smaller than the made-up screen.
  const [screenWidth, screenHeight, deviceScaleFactor] = MADE_UP.screen;
  const size = { width: 1800, height: 1000, screenWidth, screenHeight, deviceScaleFactor, mobile: false };
  await page.send('Emulation.setUserAgentOverride', { userAgent: MADE_UP.agent, acceptLanguage: 'en-US,en' });
  await page.send('Emulation.setTimezoneOverride', { timezoneId: MADE_UP.zone });
  await page.send('Emulation.setHardwareConcurrencyOverride', { hardwareConcurrency: MADE_UP.cores });
  await page.send('Emulation.setDeviceMetricsOverride', size);
}
let sent; // What the page told about the browser
function check() {
  if (!sent) throw new Error('The demo page sent nothing');
  for (const [name, value] of Object.entries(MADE_UP))
    if (JSON.stringify(sent[name]) !== JSON.stringify(value))
      throw new Error(`No pictures: the page sent a real answer for "${name}"`);
}

function serve() {
  const server = http.createServer(async (q, r) => {
    if (q.method === 'POST') {
      const parts = await q.toArray();
      sent = JSON.parse(atob(JSON.parse(Buffer.concat(parts)).facts));
    }
    const [type, body] = SITE[q.url.split('?')[0]] ?? ['text/plain', ''];
    r.writeHead(200, { 'content-type': type, 'access-control-allow-origin': '*' }).end(body);
  });
  return new Promise((ok) => {
    server.listen(0, '127.0.0.1', () => ok(server));
  });
}

const click = (selector, text) =>
  `(() => { const all = [...document.querySelectorAll(${JSON.stringify(selector)})]; const one = all.find((b) => b.innerText.includes(${JSON.stringify(text)})); one?.click(); return !!one; })()`;
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));

async function shoot(page, name) {
  await page.send('Emulation.setDeviceMetricsOverride', SIZE);
  for (const theme of ['dark', 'light']) {
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
    await wait(700);
    const { data } = await page.send('Page.captureScreenshot', { format: 'webp', quality: 88 });
    const file = path.join(OUT, `${name}-${theme}.webp`);
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
    console.log(path.relative(ROOT, file), Math.round(fs.statSync(file).size / 1024), 'KB');
  }
}

const ends = [];
const t = { after: (end) => ends.push(end) };
const wanted = new Set(process.argv.slice(2));
const isWanted = (name) => !wanted.size || wanted.has(name);
try {
  const server = await serve();
  ends.push(() => server.close());
  const { port } = server.address();
  const hosts = ['shop.example', 'guard.example'].map((h) => `MAP ${h}:80 127.0.0.1:${port}`).join(', ');
  const args = [
    '--window-size=1440,860',
    `--host-resolver-rules=${hosts}`,
    '--disable-features=HttpsUpgrades,HttpsByDefault',
  ];
  const browser = await start(t, { args });
  // The empty tab it starts with: open() waits for a page that is not empty.
  const empty = (await browser.targets()).find((one) => one.type === 'page' && one.url === 'about:blank');
  const shop = await browser.attach(empty.targetId);
  await giveMadeUp(shop);
  await shop.send('Page.navigate', { url: 'http://shop.example/' });
  await wait(3500);
  check();
  const c1 = await browser.open('chrome://c1/#Overview');
  await c1.send('Emulation.setDeviceMetricsOverride', SIZE);
  await until(
    'the numbers',
    () => c1("document.querySelectorAll('#view .row').length"),
    (n) => n > 5,
  );
  if (isWanted('overview')) await shoot(c1, 'overview');
  if (isWanted('request')) {
    await c1(click('#tabs button', 'Network'));
    await until(
      'the request',
      () => c1(click('#view .row', 'verify')),
      (x) => x,
    );
    await wait(1500);
    await shoot(c1, 'request');
  }
  if (isWanted('fingerprint')) {
    await c1(click('#tabs button', 'Fingerprint'));
    await wait(2000);
    await shoot(c1, 'fingerprint');
  }
  // What a link to the project looks like elsewhere; somebody puts it in under Settings, Social preview.
  if (isWanted('social')) {
    const art = fs.readFileSync(path.join(OUT, 'hero-dark.svg')).toString('base64');
    const html = `<body style="margin:0;height:640px;display:grid;place-items:center;background:#0f1514"><img width="1280" src="data:image/svg+xml;base64,${art}">`;
    const card = await browser.open(`data:text/html,${encodeURIComponent(html)}`);
    await card.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 640,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await wait(3200);
    const { data } = await card.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(OUT, 'social.png'), Buffer.from(data, 'base64'));
  }
  if (isWanted('decompiler')) {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-readme-'));
    ends.push(() => fs.rmSync(folder, { recursive: true, force: true }));
    const [script, trace] = ['fnv.js', 'trace.c1rec'].map((name) => path.join(folder, name));
    fs.writeFileSync(script, `${vm.trimEnd()}\nf("hello world")\n`);
    await keepTrace(null, script, trace);
    const own = await serveInterface(trace);
    ends.push(own.close);
    const desk = await browser.open(`${own.url}#VM`);
    await desk.send('Emulation.setDeviceMetricsOverride', SIZE);
    await until(
      'the program',
      () => desk('document.querySelectorAll(\'[data-grid="vm-program"] .row\').length'),
      (n) => n > 3,
      60,
    );
    await desk(click('.chips button', 'Program'));
    await wait(2500);
    await shoot(desk, 'decompiler');
  }
} finally {
  for (const end of ends.reverse()) await end();
}
