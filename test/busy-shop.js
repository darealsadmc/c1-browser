// A made-up visit of twelve seconds for charts: requests of every type that end in every way and lie over each other,
// readings, and times from a few milliseconds to seconds. The same each time.
import { AGENT, HOME, Site } from './shop.js';

const NETWORK = { process: 4294967295, stream: 1, realm: 0 };
const [API, CDN] = ['https://api.shop.example/v2', 'https://static.shop-cdn.example'];
const TYPES = {
  page: 'text/html',
  script: 'text/javascript',
  json: 'application/json',
  image: 'image/webp',
  style: 'text/css',
  font: 'font/woff2',
};
// How an answer begins, so that it is what its type says.
const BEGINS = { image: `RIFF\x24\x23\0\0WEBPVP8X\x0a${'\0'.repeat(7)}\x7f\x02\0\x7f\x01\0`, font: 'wOF2\0\x01\0\0' }; // prettier-ignore
let seed;
const some = (least, most) => {
  seed = (seed * 48271) % 2147483647;
  return least + Math.floor((seed / 2147483647) * (most - least + 1));
};

/** [at, type, url, took, size, more]: what was asked, in the order of time. */
export function asked() {
  seed = 41;
  const list = [[0, 'page', HOME, 180, 24_000]];
  const add = (...one) => list.push(one);
  for (let n = 0; n < 4; n++) add(190 + n * 12, 'style', `${CDN}/css/part${n}.css`, some(30, 120), some(3000, 18_000));
  for (let n = 0; n < 14; n++) add(200 + n * 17, 'script', `${CDN}/js/chunk${n}.js`, some(40, 400), some(8000, 90_000));
  for (let n = 0; n < 3; n++) add(260 + n * 9, 'font', `${CDN}/font/text${n}.woff2`, some(60, 160), 21_000);
  for (let n = 0; n < 46; n++) add(420 + n * some(14, 24), 'image', `${CDN}/img/${4100 + n}.webp`, some(25, 700), some(4000, 60_000)); // prettier-ignore
  for (let n = 0; n < 22; n++) add(700 + n * some(90, 130), 'json', `${API}/items?page=${n}`, some(60, 900), some(900, 14_000)); // prettier-ignore
  for (let n = 0; n < 24; n++) add(1100 + n * 440, 'json', 'https://metrics.ads.example/collect', some(20, 90), 2, { body: 900 + n * 40 }); // prettier-ignore
  for (let n = 0; n < 5; n++) add(2300 + n * 1500, 'json', `https://guard.example/v1/beat?n=${n}`, some(30, 60), 90, { status: 403, body: 6400 }); // prettier-ignore
  add(1500, 'script', 'https://guard.example/v1/guard.js', 320, 210_000);
  for (let n = 0; n < 40; n++) add(5200 + n * some(20, 40), 'image', `${CDN}/img/${4200 + n}.webp`, some(30, 500), some(4000, 50_000)); // prettier-ignore
  for (let n = 0; n < 12; n++) add(5100 + n * 70, 'json', `${API}/search?q=${n}`, some(200, 2600), some(900, 30_000));
  for (let n = 0; n < 3; n++) add(7000 + n * 600, 'json', `${API}/payments/methods`, 2200, 60, { status: 503 });
  for (let n = 0; n < 2; n++) add(6400 + n * 900, 'json', 'https://pixel.example/i', 12, 0, { status: 0, error: 105 });
  add(8800, 'json', `${API}/old/catalog`, 40, 0, { status: 302 });
  add(9000, 'json', `${API}/events/stream`, undefined, 0, { status: 0 });
  return list.toSorted((a, b) => a[0] - b[0]);
}
const READ = [
  ['Navigator', 'get userAgent', AGENT],
  ['Navigator', 'get language', 'en-GB'],
  ['Navigator', 'get hardwareConcurrency', 8],
  ['Screen', 'get width', 1920],
  ['Screen', 'get height', 1080],
  ['WebGLRenderingContext', 'getParameter', 'Example GPU'],
  ['CanvasRenderingContext2D', 'measureText', 41],
  ['Intl.DateTimeFormat', 'resolvedOptions', 'UTC'],
  ['BaseAudioContext', 'createOscillator', ''],
  ['Performance', 'now', 812],
];

const bodyOf = (type, size) =>
  Buffer.concat([Buffer.from(BEGINS[type] ?? '', 'latin1'), Buffer.alloc(size, 'a')], size);
const BEGIN = 50; // Milliseconds, when what every visit begins with is written

/** The recording of `requests`, each at exactly its time, and of readings when `reads` says so. */
export function visitOf(requests, { reads = false } = {}) {
  const site = new Site();
  const at = site.script(`${CDN}/js/chunk0.js`, 'function load(){}\nfunction look(){}\nfunction send(){}');
  const deeds = [];
  const does = (time, ...record) => deeds.push([time, ...record]);
  const sends = (time, kind, fields) => does(time, kind, fields, NETWORK);
  requests.forEach(([start, type, url, took, size = 0, { status = 200, error = 0, body = 0 } = {}], n) => {
    const task = n + 1;
    does(start, 'RequestStart', {
      name: `R.${task}`,
      url,
      frame: 'FRAME1',
      stack: type === 'page' ? undefined : at(3),
    });
    sends(start, 'NetworkRequest', { task, process: 7, request: `R.${task}`, url, method: body ? 'POST' : 'GET' });
    if (body) sends(start, 'NetworkData', { task, flags: 1, offset: 0, value: Buffer.alloc(body, 'b') });
    if (took === undefined) return;
    const end = start + took;
    if (status) sends(end, 'NetworkResponse', { task, result: status, headers: `content-type: ${TYPES[type]}\n` });
    if (size) sends(end, 'NetworkData', { task, offset: 0, value: bodyOf(type, size) });
    sends(end, 'NetworkEnd', { task, result: error, total: size, count: body });
  });
  for (let n = 0; reads && n < 260; n++) {
    const [api, name, value] = READ[(n * 7) % READ.length];
    const more = { value, valueKind: typeof value, count: 1, total: 1, stack: at(2) };
    does(1550 + n * n * 0.12, 'ApiCall', { api, name, ...more });
  }
  for (const [time, kind, fields, where] of deeds.toSorted((a, b) => a[0] - b[0]))
    site.add(kind, fields, { ...where, at: BEGIN + time });
  return site.end();
}
export const busyShop = () => visitOf(asked(), { reads: true });
