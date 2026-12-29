// The whole way in a browser: a site whose VM packs readings into a payload, and the code of one field of it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { findBrave } from '../src/browser.js';
import { capture } from '../src/capture.js';
import { importRecording } from '../src/import.js';
import { Store } from '../src/store.js';
import { harness } from '../src/verbs.js';
import { FIELDS, payloadSite } from './payload-site.js';

const ours = fs.existsSync(path.join(path.dirname(findBrave()), 'c1-interface'));

test(
  'the code of one field of a recorded request',
  { skip: !ours && 'this browser has no recorder', timeout: 300000, todo: 'not seen passing yet' },
  async (t) => {
    const site = await payloadSite();
    const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'c1-extract-')));
    t.after(() => {
      site.close();
      store.close?.();
      fs.rmSync(store.dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    });
    // A capture keeps no recording of the engine, so its recording is saved as a session, as one from `c1 live` is.
    const file = path.join(store.dir, 'visit.c1rec');
    await capture(store, site.url, { headless: true, recorded: (made) => fs.copyFileSync(made, file) });
    const id = importRecording(store, file);
    const { call } = harness(store);
    for (const field of ['fp', 'scr']) {
      const answer = await call('extract', { recording: String(id), field });
      assert.match(answer.checked ?? JSON.stringify(answer), /gave exactly the recorded value/);
      assert.deepEqual(answer.inputs.map((i) => i.api).sort(), [...FIELDS[field]].sort());
      assert.ok(answer.inputs.every((i) => i.event > 0));
      assert.ok(answer.lines < 12, answer.code.text);
      // What the program of the site does, with values that no recording has.
      const [first, second] = answer.inputs.map((i) => i.data.name);
      const { code } = answer;
      const made = runInNewContext(`(${code.text})`);
      if (field === 'scr') assert.equal(Number(made({ [first]: 1000 })), 1000 ^ 23);
      else {
        let h = 0x811c9dc5;
        for (const c of 'another agent|77') h = Math.imul(h ^ c.charCodeAt(0), 16777619);
        assert.equal(Number(made({ [first]: 'another agent', [second]: 77 })), h >>> 0);
      }
    }
  },
);
