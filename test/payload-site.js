// A site whose payload is made by a VM, with the answer written down: which reading is in which field. For everything
// that follows a payload from the request back into the VM.
import http from 'node:http';
import { compile } from '../bench/compile.js';

// `fp` is a hash of two readings, `scr` one reading behind an XOR, `v` a constant.
const PROGRAM = `function pack(salt) {
  const s = navigator.userAgent + '|' + navigator.hardwareConcurrency;
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  const body = '{"v":3,"fp":"' + (h >>> 0) + '","scr":' + (screen.width ^ salt) + '}';
  navigator.sendBeacon('/collect', body);
  return h;
}`;
/** field -> the readings it is made of */
export const FIELDS = {
  v: [],
  fp: ['Navigator.userAgent', 'Navigator.hardwareConcurrency'],
  scr: ['Screen.width'],
};
// Reads as well, but sends nothing of it.
const DECOY = `function look() { return [navigator.language, screen.height, navigator.platform, new Date().getTimezoneOffset()].join(); }
document.title = 'shop ' + look().length;
fetch('/config.json').then((r) => r.json()).then((c) => { document.body.dataset.c = c.on; });`;

export const vmScript = (seed = 11) => compile(PROGRAM, { seed }).source([23]);

export async function payloadSite({ seed } = {}) {
  const files = {
    '/': [
      'text/html',
      '<!doctype html><title>shop</title><body><script src=/site.js></script><script src=/guard.js></script>',
    ],
    '/site.js': ['text/javascript', DECOY],
    '/guard.js': ['text/javascript', vmScript(seed)],
    '/config.json': ['application/json', '{"on":1}'],
    '/collect': ['application/json', '{"ok":true}'],
  };
  const server = http.createServer((q, r) => {
    const [type, text] = files[q.url] ?? ['text/plain', ''];
    r.setHeader('content-type', type);
    r.end(text);
  });
  await new Promise((ok) => {
    server.listen(0, '127.0.0.1', ok);
  });
  return {
    url: `http://127.0.0.1:${server.address().port}/`,
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}
