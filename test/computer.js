// A recording of a page that asks a computer what it is, with answers that a test can change.
import { HOME, Site } from './shop.js';

export const WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
export const BRANDS = '"Chromium";v="140", "Not=A?Brand";v="24", "Brave";v="140"';
const CALLS = new Set(['getTimezoneOffset', 'getParameter', 'resolvedOptions']);
// `high` is what the promise of getHighEntropyValues became.
/** The bytes of the recording. `other` are answers, `headers` those of its request, in place of these. */
export function computer(other = {}, headers = {}, high = undefined) {
  const site = new Site(HOME, { started: Date.UTC(2027, 0, 15) });
  const line = site.script('https://shop.example/a.js', 'function ask(){}');
  const answers = {
    'Navigator.userAgent': WINDOWS,
    'Navigator.appVersion': WINDOWS.replace('Mozilla/', ''),
    'Navigator.platform': 'Win32',
    'Navigator.vendor': 'Google Inc.',
    'Navigator.productSub': '20030107',
    'Navigator.language': 'de-DE',
    'Navigator.hardwareConcurrency': 8,
    'WorkerNavigator.hardwareConcurrency': 8,
    'NavigatorUAData.platform': 'Windows',
    'Screen.width': 1920,
    'Screen.availWidth': 1920,
    'Date.getTimezoneOffset': -60,
    ...other,
  };
  for (const [name, value] of Object.entries(answers)) {
    const dot = name.lastIndexOf('.');
    const [api, own] = [name.slice(0, dot), name.slice(dot + 1)];
    const isCall = CALLS.has(own);
    const args = own === 'getParameter' ? [{ value: 37446, kind: 'i32' }] : undefined;
    // The engine writes lists and objects as JSON
    const [kept, kind] = typeof value === 'object' ? [JSON.stringify(value), 'json'] : [value, typeof value];
    site.read(line(1), api, isCall ? own : `get ${own}`, kept, { args, kind });
  }
  if (high) {
    site.read(line(1), 'NavigatorUAData', 'getHighEntropyValues', '', { kind: 'object Promise', edge: 9 });
    site.add('ApiAnswer', { edge: 9, result: 1, value: JSON.stringify(high), valueKind: 'json' });
  }
  const sent = { 'user-agent': WINDOWS, 'accept-language': 'de-DE,de;q=0.9', 'sec-ch-ua': BRANDS, ...headers };
  const lines = Object.entries({ 'sec-ch-ua-platform': '"Windows"', 'sec-ch-ua-mobile': '?0', ...sent });
  site.request(line(1), 'https://shop.example/x', { headers: lines.map(([k, v]) => `${k}: ${v}`).join('\n') });
  return site.end();
}
