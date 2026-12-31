// The names of variables that closures share, as the hook in the browser writes them. test/variable-names.test.js puts
// them into a recording by hand, because the V8 test program writes none.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { findBrave } from '../src/browser.js';
import { capture } from '../src/capture.js';
import { Store } from '../src/store.js';
import { harness } from '../src/verbs.js';
import { classSource, expected, source } from './closure-vm.js';

const ours = fs.existsSync(path.join(path.dirname(findBrave()), 'c1-interface'));
const options = { skip: !ours && 'this browser has no recorder', timeout: 180000 };

const scripts = {
  own: source(5),
  // A name that the browser uses for something else would mislead.
  taken: source(5).replaceAll('total', 'navigator'),
  arrows: classSource(5),
};

test('names of the script stand in the code of a VM in a recorded page', options, async (t) => {
  const page = Object.keys(scripts).map((name) => `<script src=/${name}.js></script>`).join(''); // prettier-ignore
  const server = http.createServer((q, r) => {
    const script = scripts[/^\/(\w+)\.js$/.exec(q.url)?.[1]];
    r.setHeader('content-type', script ? 'text/javascript' : 'text/html');
    r.end(script ? `document.title = ${script};` : q.url === '/' ? `<!doctype html><title>t</title>${page}` : '');
  });
  await new Promise((ok) => {
    server.listen(0, '127.0.0.1', ok);
  });
  const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'c1-vm-names-')));
  t.after(() => {
    store.close?.();
    fs.rmSync(store.dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });
  const id = await capture(store, `http://127.0.0.1:${server.address().port}/`, { headless: true });
  server.closeAllConnections();
  server.close();

  const { call } = harness(store);
  const codeOf = async (name) => {
    const [{ id: number }] = store.all('SELECT id FROM scripts WHERE instance=? AND url LIKE ?', id, `%/${name}.js`);
    const { code } = await call('vm', { recording: `${id}:${number}`, show: 'code' });
    // Its first parameter is the input in the first two.
    if (name === 'arrows') new Function(`return ${code.text}`);
    else assert.equal(new Function(`return ${code.text}`)()(7), expected(7), code.text);
    return code.text;
  };
  const own = await codeOf('own');
  assert.match(own, /\btotal \+= /, own);
  assert.doesNotMatch(own, /\bQ\b|\bposition\b/, own);
  const taken = await codeOf('taken');
  assert.doesNotMatch(taken, /\bnavigator\b/, taken);
  const arrows = await codeOf('arrows');
  assert.doesNotMatch(arrows, /\bthis\b/, arrows);
});
