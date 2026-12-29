// The copy to give away, made from a recording that the browser wrote itself: with bodies in pieces, packed answers of
// APIs and everything else that a recording made by hand can have forgotten.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import http from 'node:http';
import { partsIn } from '../src/opened.js';
import { readRecording } from '../src/recording.js';
import { shareRecording } from '../src/share.js';
import { skip, start, until } from './c1-page.js';
import { leaksIn, SECRETS } from './planted.js';

const FILL = 'nothing to see here, '.repeat(9000);
const APP = `localStorage.setItem('sid', ${JSON.stringify(SECRETS.stored)});
document.cookie = 'sid=${SECRETS.cookie}; path=/';
const field = document.querySelector('input');
function pack(more) {
  const all = { password: ${JSON.stringify(SECRETS.password)}, sid: localStorage.getItem('sid'), jar: document.cookie, more };
  return JSON.stringify({ plain: all, packed: btoa(JSON.stringify(all)) });
}
async function send() {
  const headers = { authorization: 'Bearer ${SECRETS.bearer}', 'x-auth-token': '${SECRETS.token_header}' };
  const answer = await fetch('/login/${SECRETS.stored}?t=${SECRETS.stored}', { method: 'POST', headers, body: pack(${JSON.stringify(FILL)}) });
  const got = await answer.text();
  crypto.subtle.digest('SHA-256', new TextEncoder().encode(got));
  postMessage(got.slice(0, 5000), '*');
  new Function('return ' + JSON.stringify(field.value))();
  navigator.sendBeacon('/sent', new Blob([field.value, pack('beacon')]));
  canvas();
  document.title = 'ready ' + localStorage.getItem('sid');
}
function canvas() {
  const context = document.createElement('canvas').getContext('2d');
  context.fillText(field.value, 2, 20);
  return context.canvas.toDataURL();
}
send();`;
const PAGE = `<!doctype html><link rel=icon href="data:,"><p>${SECRETS.stored_field}</p><input value="${SECRETS.stored_field}">
<script>var mine = ${JSON.stringify(SECRETS.stored_field)};</script><script src=/app.js></script>`;

async function site(t) {
  const server = http.createServer((q, r) => {
    q.resume();
    r.setHeader('set-cookie', `srv=${SECRETS.server_cookie}; HttpOnly; Path=/`);
    const [type, text] = q.url === '/' ? ['text/html', PAGE] : ['text/javascript', APP];
    if (q.url === '/' || q.url === '/app.js') {
      r.setHeader('content-type', type);
      r.end(text);
      return;
    }
    r.setHeader('content-type', 'application/json');
    r.setHeader('content-encoding', 'gzip');
    r.end(zlib.gzipSync(JSON.stringify({ hello: SECRETS.stored_field, mail: SECRETS.set, FILL })));
  });
  await new Promise((ok) => {
    server.listen(0, '127.0.0.1', ok);
  });
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${server.address().port}/`;
}

test(
  'a recording of the browser holds no secret after it was made to be shared',
  { skip, timeout: 100_000 },
  async (t) => {
    const browser = await start(t);
    const page = await browser.open(await site(t));
    await until('the page', () => page('document.title'), (title) => String(title).startsWith('ready')); // prettier-ignore
    // A browser that ends removes its session, so the files are read while it is open.
    const written = () => [...partsIn(path.join(browser.profile, 'C1 session')).values()].at(-1) ?? [];
    const contents = async () => written().map((file) => fs.readFileSync(file));
    // The drawing is the last thing the page does, and what a page calls is written a little after what it sends.
    const isDrawn = ({ kind, fields }) => kind === 'ApiCall' && fields.name === 'toDataURL';
    const isDone = (all) =>
      Array.isArray(all) &&
      all.some((bytes) => bytes.includes('/sent')) &&
      all.some((bytes) => readRecording(bytes).records.some(isDrawn));
    const files = (await until('the last request and the drawing', contents, isDone)).map((bytes, n) => {
      const file = path.join(browser.profile, `own${n}.c1rec`);
      fs.writeFileSync(file, bytes);
      return file;
    });
    const own = files.map((file) => fs.readFileSync(file).toString('latin1')).join('');
    assert.ok(leaksIn(own).length > 4, 'the browser has recorded the secrets');

    const to = path.join(browser.profile, 'shared.c1rec');
    // What only the page itself shows is no known secret, so whoever shares it has to name it.
    const told = shareRecording(files, to, { hide: [SECRETS.stored_field, SECRETS.set] });
    const bytes = fs.readFileSync(to);
    for (const text of [
      bytes.toString('latin1'),
      bytes.toString('utf8'),
      bytes.toString('utf16le'),
      bytes.subarray(1).toString('utf16le'),
    ]) {
      assert.deepEqual(leaksIn(text), []);
    }
    const { records, problems } = readRecording(bytes);
    // It was still being written, so its streams have no end yet. Nothing else is wrong with it.
    const isOpen = (problem) => /has no end$|ends inside a record$|can miss API/.test(problem);
    assert.deepEqual(problems.filter((problem) => !isOpen(problem)), []); // prettier-ignore
    const app = records.find(({ kind, fields }) => kind === 'ScriptCompiled' && fields.url?.endsWith('/app.js'));
    assert.equal(app.fields.source.length, APP.length);
    const calls = new Set(
      records.filter(({ kind }) => kind === 'ApiCall').map(({ fields: f }) => `${f.api}.${f.name}`),
    );
    for (const name of ['Storage.getItem', 'HTMLCanvasElement.toDataURL', 'Window.btoa'])
      assert.ok(calls.has(name), name);
    assert.ok(told.scripts.some(({ isKept }) => !isKept), 'the script in the page is left out'); // prettier-ignore
  },
);
