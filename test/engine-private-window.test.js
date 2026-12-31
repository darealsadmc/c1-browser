// A real private window beside an ordinary one, recorded because the settings say so. A person can read both, an agent
// only the ordinary one. What the rule covers in detail: test/private-windows.test.js, with a made-up recording.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import test from 'node:test';
import { launch } from '../src/browser.js';
import { RecordingReader } from '../src/recording.js';
import { harness } from '../src/verbs.js';
import { serve, skip } from './c1-page.js';
import { desk } from './desk.js';

// `who` stands in everything that the page does.
const pageOf = (who) =>
  `<!doctype html><title>${who}</title><link rel=icon href="data:,"><script src="/${who}.js"></script>`;
const scriptOf = (who) => `
document.cookie = '${who}Cookie=1; path=/';
localStorage.setItem('kept', '${who}Kept');
document.createElement('canvas').getContext('2d').measureText('${who}Measured');
new Worker('/${who}Worker.js').postMessage('${who}Message');
addEventListener('load', () => fetch('/${who}Sent', { method: 'POST', body: '${who}Body' }).then((r) => r.text()));`;
const site = (who) => ({
  [`/${who}`]: ['text/html', pageOf(who)],
  [`/${who}.js`]: ['text/javascript', scriptOf(who)],
  [`/${who}Worker.js`]: ['text/javascript', `onmessage = () => new TextEncoder().encode('${who}InWorker')`],
  [`/${who}Sent`]: ['text/plain', `${who}Answer`],
});
const ANSWER = /open(?:Page|Secret)\w*/g;

test(
  'an agent sees the ordinary page and nothing of the private one',
  { skip, timeout: 60000, todo: 'comes with build 53' },
  async (t) => {
    const { dir, store, save, call: asAgent } = desk(t, { typed: true, mask: false });
    const asPerson = harness(store, { mask: false }).call;
    const home = await serve(t, { ...site('openPage'), ...site('openSecret') });
    const record = path.join(dir, 'both.c1rec');
    const files = { 'C1 settings.json': JSON.stringify({ private: true }) };
    const { cdp, close } = await launch({ headless: true, record, files });
    try {
      await cdp.send('Target.createTarget', { url: `${home}/openPage` });
      // A context of the debugging interface is a profile that keeps nothing, as that of a private window is.
      const { browserContextId } = await cdp.send('Target.createBrowserContext');
      await cdp.send('Target.createTarget', { url: `${home}/openSecret`, browserContextId });
      await sleep(4000);
    } finally {
      await close();
    }
    const session = save(record);
    for (const recording of [record, String(session)]) {
      const told = async (call) => {
        const answers = [
          await call('events', { recording, limit: 500 }),
          await call('scripts', { recording }),
          await call('overview', recording === record ? { recording } : { id: session }),
          await call('find', { recording, text: 'openSecret' }).then(({ items, total }) => ({ items, total })),
        ];
        return new Set(JSON.stringify(answers).match(ANSWER));
      };
      const all = await told(asPerson);
      // What a page stores is in no list, for nobody.
      for (const who of ['openPage', 'openSecret'])
        for (const what of ['Cookie', 'Measured', 'Sent', 'Worker']) assert.ok(all.has(who + what), who + what);
      const some = await told(asAgent);
      assert.ok(some.has('openPageSent'));
      assert.deepEqual([...some].filter((word) => word.startsWith('openSecret')), []); // prettier-ignore
      assert.ok((await asAgent('events', { recording })).private_windows);
    }
    // Each part of the browser said it by itself: the network service, the browser process and the page.
    const marks = { NetworkRequest: 0, CookieOutcome: 0, RealmBegin: 0, StreamBegin: 0 };
    const bits = { NetworkRequest: 1, CookieOutcome: 8, RealmBegin: 1, StreamBegin: 2 };
    for (const { kind, fields } of new RecordingReader().feed(fs.readFileSync(record)))
      if (fields.flags & bits[kind]) marks[kind]++;
    for (const [kind, n] of Object.entries(marks)) assert.ok(n, `no ${kind} of a private window has its mark`);
  },
);
