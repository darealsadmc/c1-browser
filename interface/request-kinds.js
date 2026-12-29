// The kinds of requests: one word for what an answer holds, and the buttons above the list of requests.
const WORDS = [
  [/javascript|ecmascript/, 'script'],
  [/wasm/, 'WASM'],
  [/css/, 'style'],
  [/^image/, 'image'],
  [/font/, 'font'],
  [/^(audio|video)|mpegurl|dash\+xml/, 'media'],
  [/html/, 'page'],
  [/json/, 'JSON'],
  [/^text|xml/, 'text'],
];
// What the browser wanted the answer for says more than a content type that fits any file.
const WANTED = { stylesheet: 'style', media: 'media', script: 'script', worker: 'script', sharedworker: 'script', serviceworker: 'script', style: 'style', image: 'image', font: 'font', audio: 'media', video: 'media', track: 'media', document: 'page', iframe: 'page', frame: 'page' }; // prettier-ignore
const VAGUE = /^(application|binary)\/(octet-stream|x-binary|unknown)|^text\/plain|^(\*\/\*|unknown\/unknown)/;
const headerOf = (headers, name) => headers?.find(([k]) => k.toLowerCase() === name)?.[1]?.toLowerCase();

/** One word for what the answer of a request holds, from what the server says and what the browser wanted it for. */
export function contentOf({ headers, sentHeaders, method, type, url }) {
  if (method === 'WebSocket') return 'socket';
  const told = headerOf(headers, 'content-type');
  if (told && !VAGUE.test(told)) return WORDS.find(([sign]) => sign.test(told))?.[1] ?? 'data';
  const wanted = WANTED[headerOf(sentHeaders, 'sec-fetch-dest')];
  if (wanted) return wanted;
  if (/\.wasm$/i.test(URL.parse(url)?.pathname ?? '')) return 'WASM';
  if (told) return told.startsWith('text') ? 'text' : 'data';
  return WANTED[type?.toLowerCase()] ?? type;
}

const holds =
  (...words) =>
  (i) =>
    words.includes(i.holds);
const LISTED = ['page', 'script', 'WASM', 'JSON', 'text', 'style', 'image', 'font', 'media', 'socket'];
const KINDS = {
  page: ['Page', holds('page')],
  js: ['JS', holds('script')],
  wasm: ['WASM', holds('WASM')],
  json: ['JSON', holds('JSON')],
  text: ['Text', holds('text')],
  style: ['CSS', holds('style')],
  image: ['Image', holds('image')],
  font: ['Font', holds('font')],
  media: ['Media', holds('media')],
  socket: ['WebSocket', holds('socket')],
  other: ['Other', (i) => !LISTED.includes(i.holds)],
};
const WAYS = {
  script: ['By script', (i) => i.who],
  sent: ['Upload', (i) => i.sent > 0],
  bad: ['Failed', (i) => i.error || i.status >= 400],
};
export const SHOW = { all: ['All', () => true], ...KINDS, ...WAYS };

/**
 * The buttons: [key, title, how many]. A kind that no request has gets none, so that the row stays short; JS and WASM
 * always stand.
 */
export function choicesOf(requests, chosen) {
  return Object.entries(SHOW)
    .map(([key, [title, fits]]) => [key, title, requests.filter(fits).length])
    .filter(([key, , n]) => n || key === chosen || !(key in KINDS) || key === 'js' || key === 'wasm');
}
