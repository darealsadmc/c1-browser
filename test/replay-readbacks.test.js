// Pictures and sound a page reads back come from the recording. The same computer draws the same again, so the recorded
// bytes are changed first: only then does it show where the page got them from.
import assert from 'node:assert/strict';
import test from 'node:test';
import { ANSWER } from '../src/answers.js';
import { capture } from '../src/capture.js';
import { fields } from '../src/diff.js';
import { Store } from '../src/store.js';
import { makeTapes, readTapes } from '../src/tape.js';
import { serve, skip } from './c1-page.js';

const SITE = {
  '/': ['text/html', '<!doctype html><title>t</title><link rel=icon href="data:,"><script src="/s.js"></script>'],
  '/s.js': [
    'text/javascript',
    `(async () => {
const kinds = {}, all = a => [...new Set(a)].length === 1 ? 'all ' + a[0] : 'mixed';
const c = document.createElement('canvas'); c.width = c.height = 16;
const g = c.getContext('2d'); g.fillStyle = '#f60'; g.fillRect(0, 0, 9, 9); g.fillText('c1', 2, 12);
kinds.image = all(g.getImageData(0, 0, 16, 16).data);
kinds.url = c.toDataURL().slice(0, 14);
const w = document.createElement('canvas').getContext('webgl');
if (w) { w.clearColor(.1, .5, .9, 1); w.clear(w.COLOR_BUFFER_BIT); w.enable(w.SCISSOR_TEST); w.scissor(0, 0, 1, 1); w.clearColor(1, 0, 0, 1); w.clear(w.COLOR_BUFFER_BIT);
  const p = new Uint8Array(4 * 16); w.readPixels(0, 0, 4, 4, w.RGBA, w.UNSIGNED_BYTE, p); kinds.webgl = all(p); }
const a = new OfflineAudioContext(1, 500, 44100), o = a.createOscillator(); o.connect(a.destination); o.start();
kinds.audio = all(new Uint8Array((await a.startRendering()).getChannelData(0).buffer));
await fetch('/in', { method: 'POST', body: JSON.stringify(kinds) });
})()`,
  ],
  '/in': ['text/plain', 'ok'],
};
const sent = (store, id) =>
  Object.fromEntries(
    Object.entries(fields(store, id)).flatMap(([k, v]) => {
      const name = /body\(json\)\.(\w+)$/.exec(k)?.[1];
      return name ? [[name, v]] : [];
    }),
  );

test(
  'image data, a drawn picture, WebGL pixels and sound come from the recording',
  { skip, timeout: 60000 },
  async (t) => {
    const home = await serve(t, SITE);
    const store = Store.temporary();
    t.after(() => store.remove());
    const first = store.instance(await capture(store, `${home}/`, { headless: true }));
    const real = sent(store, first.id);
    assert.equal(real.image, 'mixed');
    assert.equal(real.audio, 'mixed');
    const config = JSON.parse(first.config);
    const seen = new Set();
    const changed = makeTapes(readTapes(store.get(config.tape)), (run) => {
      if (run.kind === ANSWER.bytes) {
        seen.add(run.api);
        return { ...run, text: Buffer.alloc(run.text.length, 7) };
      }
      return run.api.endsWith('toDataURL') ? { ...run, kind: ANSWER.latin1, text: Buffer.from('data:recorded!') } : run;
    });
    store.update('instances', first.id, { config: JSON.stringify({ ...config, tape: store.put(changed) }) });
    const got = sent(store, await capture(store, first.url, { headless: true, replay: store.instance(first.id) }));
    assert.deepEqual(
      got,
      { image: 'all 7', url: 'data:recorded!', ...(real.webgl && { webgl: 'all 7' }), audio: 'all 7' },
      [...seen].join(),
    );
    assert.equal(real.webgl, 'mixed', 'this computer can test WebGL too');
  },
);
