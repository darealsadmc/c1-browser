// Lets a page, a frame or a worker use every interface of this browser and says what the recording has of it.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { launch } from '../../src/browser.js';
import { readRecording } from '../../src/recording.js';
import { AVOIDED, TAGS } from './known.js';

const codeOf = (name) => fs.readFileSync(new URL(name, import.meta.url), 'utf8');
const WALK = `${codeOf('seeds.js')}\n${codeOf('walk.js')}`;
// What the language itself has comes from V8 and passes none of the ways into the browser.
const LANGUAGE = vm.runInNewContext('Object.getOwnPropertyNames(globalThis)');
export const PLACES = ['page', 'frame', 'worker'];

const settings = JSON.stringify({ language: LANGUAGE, avoided: Object.keys(AVOIDED), tags: TAGS });
const TELL = `const tell = (what) => fetch('/done', { method: 'POST', body: JSON.stringify(what) });`;
// Where it stands is told on the way, so that a browser that hangs or falls over names the interface.
const STEP = `(name) => fetch('/at', { method: 'POST', body: name }).catch(() => {})`;
const RUN = `walkInterfaces(${settings}, ${STEP}).then(tell, (e) => tell({ failed: String(e?.stack ?? e) }));`;
const html = (code) => `<!doctype html><title>t</title><link rel=icon href="data:,"><body><script>${code}</script>`;
const FILES = {
  '/page': ['text/html', html(`${WALK}\n${TELL}\n${RUN}`)],
  '/frame': ['text/html', '<!doctype html><title>t</title><link rel=icon href="data:,"><iframe src="/page"></iframe>'],
  '/worker': ['text/html', html("new Worker('/worker.js')")],
  '/worker.js': ['text/javascript', `${WALK}\n${TELL}\n${RUN}`],
  '/c1.json': ['application/json', '{}'],
};

/** { uses, unreached, interfaces, records } of one of PLACES. */
export async function walkIn(t, place, { seconds = 50, args = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-every-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const done = Promise.withResolvers();
  let last = 'the start';
  const site = http.createServer((request, response) => {
    const [type, text] = FILES[request.url] ?? ['text/javascript', ''];
    response.setHeader('content-type', type);
    response.setHeader('server-timing', 'c1;dur=1');
    if (request.method !== 'POST') {
      response.end(text);
      return;
    }
    const pieces = [];
    request.on('data', (piece) => pieces.push(piece));
    request.on('end', () => {
      response.end();
      const text = String(Buffer.concat(pieces));
      if (request.url === '/at') last = text;
      if (request.url === '/done') done.resolve(JSON.parse(text));
    });
  });
  await new Promise((ok) => {
    site.listen(0, '127.0.0.1', ok);
  });
  t.after(() => {
    site.closeAllConnections();
    site.close();
  });
  const record = path.join(dir, 'a.c1rec');
  const browser = await launch({ headless: true, record, args: ['--mute-audio', ...args] });
  let end;
  try {
    const origin = `http://127.0.0.1:${site.address().port}`;
    // Whatever asks a person for something is refused at once.
    await browser.cdp.send('Browser.grantPermissions', { origin, permissions: [] });
    await browser.cdp.send('Target.createTarget', { url: `${origin}/${place}` });
    const late = new Promise((ok) => {
      end = setTimeout(() => ok({ failed: `not done after ${seconds} s, last at ${last}` }), seconds * 1000);
    });
    const told = await Promise.race([done.promise, late]);
    await new Promise((ok) => {
      setTimeout(ok, 1500); // The last numbers are written a second later
    });
    await browser.close();
    if (told.failed) throw new Error(told.failed);
    return { ...told, records: readRecording(fs.readFileSync(record)).records };
  } finally {
    clearTimeout(end);
    await browser.close().catch(() => {});
  }
}

// The object is of the one interface and its functions are of the other.
const STYLE = /^CSSStyle(Declaration|Properties)$/;
const RANK = ['missing', 'counted', 'threw', 'line', 'told'];
function howMuch({ stack, value, valueKind }) {
  if (valueKind === 'threw') return stack?.length ? 'told' : 'threw';
  if (!stack?.length) return 'counted';
  return value === undefined && !valueKind ? 'line' : 'told';
}
/**
 * `${interface} ${member}` -> how much of it was recorded at best: 'told' with line and answer, 'line' without an
 * answer, 'threw' (that it threw, without a line), or 'counted'.
 */
export function recorded(records) {
  const found = new Map();
  for (const { kind, fields: f } of records) {
    if (kind !== 'ApiCall') continue;
    const how = howMuch(f);
    const isNamed = f.flags & 1; // A property was named: list[0], localStorage.id
    const key = isNamed ? `${STYLE.test(f.api) ? 'CSSStyle' : f.api} by name` : `${f.api || f.name} ${f.name}`;
    if (RANK.indexOf(found.get(key)) < RANK.indexOf(how)) found.set(key, how);
  }
  return found;
}
/** What the recording has of one use, see recorded(); 'missing' when it has nothing. */
export function stateOf(found, use) {
  const at = use.indexOf(' ');
  const [api, member] = [use.slice(0, at), use.slice(at + 1).replace(/^static /, '')];
  if (member === 'by name') return found.get(`${STYLE.test(api) ? 'CSSStyle' : api} by name`) ?? 'missing';
  return found.get(`${api} ${member === 'constructor' ? api : member}`) ?? 'missing';
}
