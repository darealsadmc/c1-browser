// Pages that once ended our browser or a page of it. Each has to go on working while everything is recorded.
import assert from 'node:assert/strict';
import test from 'node:test';
import { serve, skip, start, until } from './c1-page.js';

const ADD =
  '[0,97,115,109,1,0,0,0,1,7,1,96,2,127,127,1,127,3,2,1,0,7,7,1,3,97,100,100,0,0,10,9,1,7,0,32,0,32,1,106,11]';
const BYTES = `new Uint8Array(${ADD})`;

// The compiler is done at a moment when no script runs.
const WAYS = {
  'WebAssembly.compile': `WebAssembly.compile(${BYTES}).then(() => { out = 'done'; })`,
  'WebAssembly.instantiate': `WebAssembly.instantiate(${BYTES}).then(x => { out = x.instance.exports.add(1, 2) === 3 && 'done'; })`,
  'WebAssembly.compileStreaming': `WebAssembly.compileStreaming(new Response(${BYTES}, { headers: { 'content-type': 'application/wasm' } })).then(() => { out = 'done'; })`,
  'a worker': `new Worker(URL.createObjectURL(new Blob(['WebAssembly.compile(${BYTES}).then(() => postMessage("done"))']))).onmessage = e => { out = e.data; }`,
  'a frame that is gone': `{ const f = document.body.appendChild(document.createElement('iframe')); f.contentWindow.WebAssembly.compile(${BYTES}); f.contentWindow.navigator.userAgentData?.getHighEntropyValues(['platformVersion']); f.remove(); setTimeout(() => { out = 'done'; }, 500); }`,
};

test('a page lives on when WASM is compiled in the background', { skip, timeout: 60000 }, async (t) => {
  const home = await serve(t, { '/': ['text/html', '<!doctype html><body>'] });
  const browser = await start(t);
  await Promise.all(
    Object.entries(WAYS).map(async ([name, code]) => {
      const page = await browser.open(`${home}/?${encodeURIComponent(name)}`);
      await page(`window.out = ''; ${code}; 1`);
      await until(
        name,
        () => page('window.out'),
        (out) => out === 'done',
      );
    }),
  );
  assert.ok(true);
});
