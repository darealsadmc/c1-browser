// How the browser ends when it recorded, and what an answer says when it was ended by force. Local pages only.
import assert from 'node:assert/strict';
import { ChildProcess } from 'node:child_process';
import http from 'node:http';
import test from 'node:test';
import { launch } from '../src/browser.js';
import { capture } from '../src/capture.js';
import { Cdp } from '../src/cdp.js';
import { Store } from '../src/store.js';
import { traceRun } from '../src/trace-run.js';
import { skip } from './c1-page.js';

const PAGE = '<!doctype html><title>end</title><script>new Worker("/w.js"); navigator.userAgent</script>';
const WORKER = 'performance.now(); if (location.search) for (;;) ;';

async function site(t, page = PAGE) {
  const server = http.createServer((q, r) => {
    const isPage = q.url === '/';
    r.setHeader('content-type', isPage ? 'text/html' : 'text/javascript');
    r.end(isPage ? page : WORKER);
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

function room(t) {
  const store = Store.temporary();
  t.after(() => store.remove());
  return store;
}
const gapsOf = (store, id) => store.db.prepare('SELECT what, detail FROM gaps WHERE instance = ?').all(id);

test('a page and a worker that never stop computing do not hold the end up', { skip, timeout: 90000 }, async (t) => {
  const url = await site(
    t,
    `${PAGE.replace('/w.js', '/w.js?busy')}<script>setTimeout(() => { for (;;) ; }, 500)</script>`,
  );
  const store = room(t);
  const browser = await launch({ headless: true, record: `${store.dir}/end.c1rec` });
  const { targetId } = await browser.cdp.send('Target.createTarget', { url });
  assert.ok(targetId);
  await new Promise((ok) => {
    setTimeout(ok, 3000);
  });
  const began = Date.now();
  assert.equal(await browser.close(), true);
  t.diagnostic(`closed after ${Date.now() - began} ms`);
});

test('a browser that ended by itself is not called killed', { skip, timeout: 90000 }, async (t) => {
  const store = room(t);
  const id = await capture(store, await site(t), { headless: true });
  assert.deepEqual(gapsOf(store, id).filter((g) => /force|no end/.test(g.detail)), []); // prettier-ignore
});

// Ends the browser by force in the moment in which it is asked to close.
function killAtTheEnd(t) {
  const { spawn } = ChildProcess.prototype;
  const { send } = Cdp.prototype;
  let browser;
  t.after(() => {
    ChildProcess.prototype.spawn = spawn;
    Cdp.prototype.send = send;
  });
  ChildProcess.prototype.spawn = function (options) {
    if (/brave/i.test(options.file)) browser = this;
    return spawn.call(this, options);
  };
  Cdp.prototype.send = function (method, ...rest) {
    if (method === 'Browser.close') browser.kill();
    return send.call(this, method, ...rest);
  };
}
const CUT = /ended by force.*no end for the streams .*\d+:1/;

test('one that was ended by force is, with the streams that have no end', { skip, timeout: 90000 }, async (t) => {
  const store = room(t);
  const url = await site(t);
  const whole = await capture(store, url, { headless: true });
  killAtTheEnd(t);
  const id = await capture(store, url, { headless: true });
  const told = gapsOf(store, id).filter((g) => g.what === 'recording');
  assert.equal(told.length, 1, JSON.stringify(told));
  assert.match(told[0].detail, CUT);
  // A trace says it as well.
  const source = /<script>(.*?)<\/script>/.exec(PAGE)[1];
  const { killed } = await traceRun(store, whole, { level: 'calls', parts: [{ source }] });
  assert.match(killed, CUT);
});
