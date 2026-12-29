// The origin of each field of a request in a real browser: readings, who read them, and who put the value there.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { findBrave } from '../src/browser.js';
import { capture } from '../src/capture.js';
import { importRecording } from '../src/import.js';
import { Store } from '../src/store.js';
import { harness } from '../src/verbs.js';

const ours = fs.existsSync(path.join(path.dirname(findBrave()), 'c1-interface'));

// The script stands in the HTML, behind other lines, so places have to be told in the lines of the file.
const PAGE = `<!doctype html><title>origin</title>
<body>
<script>function screenOf() { return screen.width + 'x' + screen.height; }
function collect(data) {
  data.agent = navigator.userAgent;
  data.device = { cores: navigator.hardwareConcurrency, size: screenOf(), kind: 'fixed' };
}
function post(where, body) { fetch(where, { method: 'POST', body }); }
const data = { v: 1 };
collect(data);
post('/form', 'k=1&d=' + encodeURIComponent(btoa(JSON.stringify(data))) + '&w=' + screen.width);
fetch('/query?lang=' + navigator.language + '&list=' + screen.height + '&list=' + screen.width);
const xhr = new XMLHttpRequest();
xhr.open('POST', '/json');
xhr.send(JSON.stringify({ deep: [{ lang: navigator.language }], id: 7 }));
</script>`;

test(
  'each field of a form, an address and JSON leads to its readings and to the functions',
  { skip: !ours && 'this browser has no recorder', timeout: 300000, todo: 'not seen passing yet' },
  async (t) => {
    const server = http.createServer((q, r) => {
      r.setHeader('content-type', 'text/html');
      r.end(q.url === '/' ? PAGE : 'ok');
    });
    await new Promise((ok) => {
      server.listen(0, '127.0.0.1', ok);
    });
    const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'c1-origin-')));
    t.after(() => {
      server.closeAllConnections();
      server.close();
      store.close?.();
      fs.rmSync(store.dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    });
    const file = path.join(store.dir, 'visit.c1rec');
    const keep = { headless: true, recorded: (made) => fs.copyFileSync(made, file) };
    await capture(store, `http://127.0.0.1:${server.address().port}/`, keep);
    const recording = String(importRecording(store, file));
    const { call } = harness(store, { typed: false });
    const { events } = await call('events', { recording, kind: 'send', limit: 100 });
    const lines = PAGE.split('\n');
    const read = async (name, field) => {
      const { event } = events.find((e) => JSON.stringify(e).includes(name));
      const answer = await call('payload', { recording, event, field });
      assert.ok(answer.fields, JSON.stringify(answer));
      return new Map(
        answer.fields.map((f) => {
          const [, fn, line, column] = /^(?:(\S+) )?\S+:(\d+):(\d+)$/.exec(f.put_by) ?? [];
          const from = f.made_of.map((m) => m.api).sort();
          assert.ok(f.made_of.every((m) => m.event > 0));
          return [f.data.field, { from, fn, at: lines[line - 1]?.slice(column - 1), all: f }];
        }),
      );
    };
    const form = await read('/form');
    assert.deepEqual([...form.keys()], ['k', 'd', 'd (base64).v', 'd (base64).agent', 'd (base64).device.cores', 'd (base64).device.size', 'd (base64).device.kind', 'w']); // prettier-ignore
    const agent = form.get('d (base64).agent');
    assert.deepEqual([agent.from, agent.fn], [['Navigator.userAgent'], 'collect']);
    assert.equal(agent.at, 'agent = navigator.userAgent;');
    const size = form.get('d (base64).device.size');
    assert.deepEqual([size.from, size.fn], [['Screen.height', 'Screen.width'], 'collect']);
    assert.match(size.at, /^size: screenOf\(\)/);
    assert.match(size.all.made_of[0].read_by[0], /^screenOf /);
    assert.deepEqual(form.get('d (base64).device.kind').from, []);
    assert.deepEqual(form.get('w').from, ['Screen.width']);
    assert.deepEqual(form.get('k').from, []);

    const query = await read('/query');
    assert.deepEqual(
      [...query].map(([name, { from }]) => [name, from]),
      [
        ['lang', ['Navigator.language']],
        ['list[0]', ['Screen.height']],
        ['list[1]', ['Screen.width']],
      ],
    );
    const json = await read('/json', 'deep');
    assert.deepEqual([...json.keys()], ['deep.0.lang']);
    assert.deepEqual(json.get('deep.0.lang').from, ['Navigator.language']);
  },
);
