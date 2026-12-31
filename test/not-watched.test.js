// A page makes its interpreter out of a text that is new in each run, so it is not watched. The answers have to say
// so, and first of all: what is left of the VM looks like a VM that nobody can read.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { findBrave } from '../src/browser.js';
import { captureQuiet } from '../src/capture.js';
import { unwatchedIn } from '../src/lift.js';
import { Shadow, stepsOf } from '../src/shadow.js';
import { sourceOf } from '../src/step-traces.js';
import { unwatchedNote } from '../src/step-threads.js';
import { Store } from '../src/store.js';
import { doubts, follow } from '../src/taint.js';
import { TracedVm } from '../src/traced-vm.js';
import { skip } from './hook.js';

const ours = fs.existsSync(path.join(path.dirname(findBrave()), 'c1-interface'));

// Every way to run a function, each a number of times of its own.
const HELPER = `var f1 = (x) => x, f2 = (x) => x, f3 = (x) => x, f4 = (x) => x, set = (r, n, v) => { r[n] = v; };
  var Made = function () { this.a = 1; };`;
const VM = `const code = [0, 1, 7, 0, 2, 5, 1, 1, 2, 2, 1, 3]; const r = [];
  let at = 0, out = 0, rounds = 0, open = true;
  while (open) {
    switch (code[at++]) {
      case 0: set(r, code[at++], code[at++]); break;
      case 1: set(r, code[at++], r[1] + r[code[at++]]); break;
      case 2: out += r[code[at++]]; at = ++rounds < 100 ? 0 : 11; break;
      case 3: open = false; break;
    }
  }`;
const PAGE = {
  '/main.js': `(0, eval)('/* ' + performance.now() + ' */' + ${JSON.stringify(HELPER)});
    f1(1); f2.call(null, 1); f2.call(null, 2); f3.apply(null, [1]); f3(1); f3(...[1, 2]);
    for (let i = 0; i < 4; i++) new Made();
    ${VM}`,
};

test(
  'an interpreter with a new text in each run is named',
  { skip: !ours && 'this browser has no recorder', timeout: 90000 },
  async (t) => {
    const server = http.createServer((q, r) => {
      r.setHeader('content-type', q.url === '/' ? 'text/html' : 'text/javascript');
      r.end({ '/': '<!doctype html><title>t</title><script src=/main.js></script>', ...PAGE }[q.url] ?? '');
    });
    await new Promise((ok) => {
      server.listen(0, '127.0.0.1', ok);
    });
    const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'c1-unwatched-')));
    t.after(() => {
      server.closeAllConnections();
      server.close();
      store.close?.();
      fs.rmSync(store.dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    });
    const id = await captureQuiet(store, `http://127.0.0.1:${server.address().port}/`, { args: ['--headless=new'] });
    const [{ id: script }] = store.all("SELECT id FROM scripts WHERE instance=? AND url LIKE '%/main.js'", id);
    // As if the text of the recorded page had been another one, whatever the clock of a replay says.
    const [made] = store.all('SELECT id FROM scripts WHERE instance=? AND maker=?', id, script);
    store.db.prepare('UPDATE scripts SET hash=? WHERE id=?').run(store.put('1 // another text'), made.id);

    const [records] = await sourceOf(store, `${id}:${script}`).trace();
    const shadow = new Shadow(records);
    shadow.run(stepsOf(records));
    assert.deepEqual(
      [...shadow.unwatched.values()].sort((a, b) => a - b),
      [1, 2, 3, 4, 300],
    );
    const note = unwatchedNote(records, shadow.unwatched);
    assert.match(note, /^NOT WHOLE: functions of script \d+ \(\d+ characters\) ran 310 times without being watched\. /);
    const thread = `${records[0].process}:${records[0].stream}`;
    assert.equal(doubts(records, [{ thread, ...follow(records, thread) }])[0], note);
    new TracedVm(records);
    assert.equal(unwatchedNote(records, unwatchedIn(records)), note);

    // With every script watched nothing is missing, and nothing is said.
    const [all] = await sourceOf(store, `${id}:${script}:all`).trace();
    const whole = new Shadow(all);
    whole.run(stepsOf(all));
    assert.equal(unwatchedNote(all, whole.unwatched), null);
  },
);

test('functions that were watched are never counted', { skip }, async () => {
  const script = path.join(os.tmpdir(), `c1-watched-${process.pid}.js`);
  fs.writeFileSync(
    script,
    `${HELPER}${VM}
    function* g() { yield 1; }
    class A { constructor() { this.a = f1(1); } get b() { return f1(2); } }
    class B extends A { constructor() { super(); } }
    f1.call(null, 1); f1.apply(null, [1]); f1(...[1]); f1.bind(null, 1)(); new A().b; new B(); new Made();
    [...g()]; [1, 2].map(f1); [2, 1].sort((a, b) => a - b); 'ab'.replace(/a/, () => 'c');
    try { (() => { throw 1; })(); } catch {}
    (async () => { await f1(1); })();`,
  );
  const [records] = await sourceOf(null, script).trace();
  fs.rmSync(script);
  const shadow = new Shadow(records);
  shadow.run(stepsOf(records));
  assert.equal(unwatchedNote(records, shadow.unwatched), null);
});

test('one small function is a note and no alarm, and several scripts are named together', () => {
  const records = [{ kind: 'ScriptCompiled', fields: { script: 7, source: '12345' } }];
  assert.equal(unwatchedNote(records, new Map()), null);
  assert.match(
    unwatchedNote(records, new Map([['7:0', 1]])),
    /^functions of script 7 \(5 characters\) ran once without being watched\. What/,
  );
  const many = new Map([
    ['8:0', 60],
    ['7:0', 40],
    ['7:9', 30],
    ['9:1', 1],
  ]);
  assert.match(
    unwatchedNote(records, many),
    /^NOT WHOLE: functions of script 7 \(5 characters\) ran 70 times .*, and functions of 2 other scripts\. /,
  );
});
