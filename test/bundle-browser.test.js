// A visit with a VM, put into a bundle in one store and opened in another: it runs there again, gives the same, and the
// VM decodes to the program that came with it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { compile } from '../bench/compile.js';
import { findBrave } from '../src/browser.js';
import { capture, captureQuiet } from '../src/capture.js';
import { Store } from '../src/store.js';
import { harness } from '../src/verbs.js';

const ours = fs.existsSync(path.join(path.dirname(findBrave()), 'c1-interface'));
const options = { skip: !ours && 'this browser has no recorder', timeout: 160_000, todo: 'not seen passing yet' };

const PROGRAM = `function f(salt) { const s = 'k' + Math.random() + navigator.language;
  let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  navigator.sendBeacon('/v', '' + (h ^ salt)); return h; }`;

test('a bundle runs again in another store, and proves the program in it', options, async (t) => {
  const script = compile(PROGRAM, { seed: 4 }).source([7]);
  const server = http.createServer((q, r) => {
    r.setHeader('content-type', q.url === '/vm.js' ? 'text/javascript' : 'text/html');
    r.end(q.url === '/vm.js' ? script : '<!doctype html><title>t</title><script src=/vm.js></script>');
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const desk = () => {
    const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'c1-bundle-')));
    const { call, close } = harness(store, { typed: true });
    t.after(async () => {
      await close();
      store.close();
      fs.rmSync(store.dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    });
    return { store, call };
  };
  const [here, there] = [desk(), desk()];
  const recording = String(await captureQuiet(here.store, `http://127.0.0.1:${server.address().port}/`, { headless: true })); // prettier-ignore
  server.closeAllConnections();
  server.close(); // Nothing can be asked again
  const vm = async (x, name) => (await x.call('scripts', { recording: name })).scripts.find((s) => s.url?.text.endsWith('/vm.js')).script; // prettier-ignore
  const { file, programs } = await here.call('bundle', { recording, script: await vm(here, recording) });
  assert.ok(programs[0].instructions > 20);

  const { recording: id } = await there.call('import', { recording: file });
  const { scripts } = await there.call('check_program', { recording: id });
  assert.deepEqual(scripts, [{ script: await vm(there, id) }]);
  const proof = await there.call('check_program', { recording: id, script: scripts[0].script });
  assert.deepEqual([proof.same, proof.total, proof.instructions], [true, 0, programs[0].instructions]);

  // The random number is the recorded one, so the page sends the same.
  const source = there.store.instance(Number(id));
  const again = await capture(there.store, source.url, { headless: true, replay: source });
  const sentIn = (instance) => {
    const [{ req_body: body }] = there.store.all("SELECT req_body FROM requests WHERE instance=? AND url LIKE '%/v'", instance); // prettier-ignore
    return there.store.get(body).toString();
  };
  assert.match(sentIn(Number(id)), /^-?\d+$/);
  assert.equal(sentIn(again), sentIn(Number(id)));
});
