// Brave's shields change answers and run code of their own in a page before the page's. A replay has them as they were
// in the recording, also when that comes from a person and does not say it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { capture } from '../src/capture.js';
import { importRecording } from '../src/import.js';
import { readRecording } from '../src/recording.js';
import { Store } from '../src/store.js';
import { traceRun } from '../src/trace-run.js';
import { skip } from './c1-page.js';

const CODE = `
const context = document.querySelector('canvas').getContext('2d');
context.fillText('shields', 5, 9);
const said = [navigator.userAgent, screen.width, document.querySelector('canvas').toDataURL().length, Date.now()];
setTimeout(() => fetch('/result', { method: 'POST', body: JSON.stringify(said) }), 50);
`;
const PAGE = `<!doctype html><title>t</title><canvas></canvas><script>${CODE}</script>`;

for (const shields of [true, false])
  test(`a replay runs with shields ${shields ? 'on' : 'off'} like the recording`, { skip, timeout: 200_000 }, async (t) => {
    const store = Store.temporary();
    const server = http.createServer((q, r) => {
      r.setHeader('content-type', q.url === '/' ? 'text/html' : 'text/plain');
      r.end(q.url === '/' ? PAGE : 'ok');
    });
    await new Promise((r) => {
      server.listen(0, '127.0.0.1', r);
    });
    t.after(() => {
      server.close();
      store.remove();
    });
    const url = `http://127.0.0.1:${server.address().port}/`;
    // Code of Brave in its own worlds, out of the recording: a capture does not save it.
    const ownIn = (records) => {
      const isOwn = (r) => r.kind === 'RealmBegin' && r.fields.world > 0 && r.fields.world <= 11;
      const realms = new Set(records.filter(isOwn).map((r) => `${r.process} ${r.realm}`));
      return records.filter((r) => r.kind === 'ScriptCompiled' && realms.has(`${r.process} ${r.realm}`)).length;
    };
    const run = async (how) => {
      let own;
      const recorded = (file) => {
        own = ownIn(readRecording(fs.readFileSync(file)).records);
        fs.copyFileSync(file, how.replay ? path.join(store.dir, 'again.c1rec') : visit);
      };
      const id = await capture(store, url, { headless: true, idle: 1000, timeout: 30_000, ...how, recorded });
      return { id, own, ...JSON.parse(store.instance(id).config) };
    };
    const visit = path.join(store.dir, 'visit.c1rec');
    const first = await run({ shields });
    t.diagnostic(`${first.own} scripts of Brave itself`);
    assert.equal(first.own > 0, shields);

    const imported = importRecording(store, visit, { url });
    assert.equal(JSON.parse(store.instance(imported).config).shields, undefined, 'as the recording of a person');
    for (const source of [first.id, imported]) {
      const again = await run({ replay: store.instance(source) });
      assert.deepEqual([again.shields, again.own > 0], [shields, shields]);
      assert.equal(again.replay.real, 0, JSON.stringify(again.replay.divergences));
      assert.ok(again.replay.same || again.replay.order.some((o) => o.recorded > 0), 'the main page is compared');
    }
    // Traces, what_if, test and stepping all go through capture() with a copy of the session.
    const { recording } = await traceRun(store, imported, { level: 'steps', parts: [{ source: CODE }], megabytes: 4 });
    assert.equal(ownIn(recording.records) > 0, shields);
  }); // prettier-ignore
