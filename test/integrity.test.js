// The integrity gate: what a script can find out about the browser it runs in must be the same in the baseline build
// (Brave without a change of ours), in our build, and in our build while it records. In a page, a frame and a worker.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { launch } from '../src/browser.js';
import { probe } from './integrity-probe.js';

const HOME = process.env.C1_SRC ?? 'C:\\src\\c1';
const OURS = process.env.C1_BROWSER ?? path.join(HOME, 'src/out/Component/brave.exe');
const BASELINE = process.env.C1_BASELINE ?? path.join(HOME, 'baseline/brave.exe');
const skip = [OURS, BASELINE].every((file) => fs.existsSync(file)) ? false : 'both browser builds are needed';

const PLACES = ['page', 'frame', 'worker'];
// How far two ranges of depths may be apart. In a page that just began V8 changes compilers in the middle of a
// recursion, so there even one browser gives 12,381 and then 13,701. Where code is warm, as in
// the frame, a range is one number.
const DEPTH = 0.05;
// What a page can notice by its clock while it is recorded, and nothing else: calls of WASM and readings take longer.
// The numbers are under Decisions in PLAN.md. This is not fine, it is only known.
const KNOWN = ['wasm', 'reading'];
// So many times as long as in the baseline may a call take. Only a rough guard; the numbers are printed.
const SLOWER = 4;
const send = (where) => `probe().then((r) => ${where}.postMessage(r));`;
const FILES = {
  '/': `<!doctype html><title>t</title><body><script src="/probe.js"></script><script>(async () => {
    const next = (target) => new Promise((ok) => { target.onmessage = (e) => ok(e.data); });
    const page = await probe();
    document.body.append(Object.assign(document.createElement('iframe'), { src: '/frame' }));
    const frame = await next(window);
    const worker = await next(new Worker('/worker.js'));
    fetch('/done', { method: 'POST', body: JSON.stringify({ page, frame, worker }) });
  })();</script>`,
  '/frame': `<!doctype html><script src="/probe.js"></script><script>${send('parent')}</script>`,
  '/probe.js': probe.toString(),
  '/worker.js': `${probe}\n${send('self')}`,
};

async function look(program, record, args = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-test-'));
  const done = Promise.withResolvers();
  const site = http.createServer(async (q, r) => {
    const parts = await q.toArray();
    if (q.url === '/done') done.resolve(JSON.parse(Buffer.concat(parts)));
    r.setHeader('content-type', q.url.endsWith('.js') ? 'text/javascript' : 'text/html');
    r.end(FILES[q.url] ?? '');
  });
  await new Promise((ok) => {
    site.listen(0, '127.0.0.1', ok);
  });
  const browser = await launch({
    headless: true,
    program,
    args,
    ...(record && { record: path.join(dir, 'run.c1rec') }),
  });
  const late = setTimeout(() => done.reject(new Error('the page did not finish')), 100000);
  try {
    assert.equal(browser.recording, record);
    const { port } = site.address();
    await browser.cdp.send('Target.createTarget', { url: `http://127.0.0.1:${port}/` });
    return JSON.parse(JSON.stringify(await done.promise).replaceAll(`:${port}`, ''));
  } finally {
    clearTimeout(late);
    await browser.close();
    site.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ["page global.x: this, not that"], every single thing that differs.
function differences(before, after) {
  const out = [];
  for (const where of PLACES)
    for (const part of ['surface', 'values', 'order']) {
      const [a, b] = [before[where][part], after[where][part]];
      for (const key of new Set([...Object.keys(a), ...Object.keys(b)]))
        if (a[key] !== b[key]) out.push(`${where} ${part} ${key}: ${b[key]}, not ${a[key]}`);
    }
  return out;
}
const deep = (before, after) =>
  PLACES.flatMap((where) =>
    Object.entries(before[where].depths)
      .filter(([way, [least, most]]) => {
        const [low, high] = after[where].depths[way];
        return low > most * (1 + DEPTH) || high < least * (1 - DEPTH);
      })
      .map(([way, range]) => ({ way, says: `${where} ${way}: ${after[where].depths[way]}, not ${range}` })),
  );
const slow = (before, after) =>
  PLACES.flatMap((where) =>
    Object.entries(before[where].costs)
      .filter(([what, us]) => what !== 'nothing' && after[where].costs[what] > us * SLOWER)
      .map(([what, us]) => ({ way: what, says: `${where} ${what}: ${after[where].costs[what]} µs, not ${us}` })),
  );
const apart = (before, after) => [...deep(before, after), ...slow(before, after)];
const unknown = (list) => list.filter(({ way }) => !KNOWN.includes(way)).map(({ says }) => says);

test(
  'a script finds the same in the baseline, in our build and while it records',
  { skip, timeout: 400000 },
  async (t) => {
    const baseline = await look(BASELINE, false);
    const ours = await look(OURS, false, ['--c1-no-record']);
    const recorded = await look(OURS, true);
    const things = PLACES.map((where) => Object.keys(baseline[where].surface).length);
    t.diagnostic(`${things.join(' + ')} things compared in ${PLACES.join(', ')}`);
    for (const where of PLACES)
      for (const [what, us] of Object.entries(baseline[where].costs)) {
        const all = [us, ours[where].costs[what], recorded[where].costs[what]];
        t.diagnostic(`${where} ${what}: ${all.map((n) => n.toFixed(3)).join(' / ')} µs`);
      }
    for (const where of PLACES)
      t.diagnostic(
        `${where} depths: ${[baseline, ours, recorded].map((r) => JSON.stringify(r[where].depths)).join(' / ')}`,
      );
    assert.ok(
      things.every((n) => n > 5000),
      things.join(),
    );
    assert.deepEqual(differences(baseline, ours).slice(0, 40), []);
    assert.deepEqual(differences(baseline, recorded).slice(0, 40), []);
    for (const known of apart(baseline, recorded)) t.diagnostic(`differs: ${known.says}`);
    assert.deepEqual(
      apart(baseline, ours).map((d) => d.says),
      [],
    );
    assert.deepEqual(unknown(apart(baseline, recorded)), []);

    // That a difference would be found at all.
    const changed = structuredClone(ours);
    changed.frame.surface['global.Navigator.prototype.webdriver'] += ' ';
    assert.equal(differences(baseline, changed).length, 1);
  },
);
