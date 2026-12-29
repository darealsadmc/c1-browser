// How much slower a page runs while its steps are written down: one recorded page with a VM, a frame, a worker and code
// from eval, replayed without a trace and with one. Run it before and after a change of the hook.
//   node scripts/trace-speed.js [rounds]        C1_BROWSER names the browser
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { caseNamed } from '../bench/benchmark/cases.js';
import { capture, captureQuiet } from '../src/capture.js';
import { readRecording } from '../src/recording.js';
import { Store } from '../src/store.js';
import { traceRun } from '../src/trace-run.js';

const rounds = Number(process.argv[2] ?? 3);
const vm = caseNamed('confuser-vm-strong/gcd');
const VM = vm.script(vm.seen);
// The clock of a replay is the recorded one. So the page marks where its work begins and ends, and the recorder has the
// time of both.
const MAIN = `
localStorage.getItem('begin');
for (let i = 0; i < 3; i++) (0, eval)(${JSON.stringify(VM)});
let sum = 0;
for (let i = 0; i < 300; i++) sum += eval('(function (x) { return x ^ ' + i + '; })')(i + 1);
for (let i = 0; i < 2000; i++) document.body.append(Object.assign(document.createElement('div'), { textContent: i + sum }));
localStorage.getItem('end');
`;
const SITE = {
  '/': [
    'text/html',
    `<!doctype html><title>t</title><body><iframe src=/frame></iframe><script src=/main.js></script>
    <script>new Worker('/worker.js')</script>`,
  ],
  '/frame': ['text/html', '<!doctype html><script src=/vm.js></script>'],
  '/main.js': ['text/javascript', MAIN],
  '/vm.js': ['text/javascript', VM],
  '/worker.js': ['text/javascript', "importScripts('/vm.js')"],
};
const server = http.createServer((q, r) => {
  const [type, body] = SITE[q.url] ?? ['text/plain', ''];
  r.setHeader('content-type', type);
  r.end(body);
});
await new Promise((ok) => {
  server.listen(0, '127.0.0.1', ok);
});
const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'c1-trace-speed-')));

// Milliseconds between the two marks, and what the trace holds.
function timesOf({ records }) {
  const at = (key) =>
    records.find((r) => r.kind === 'ApiCall' && r.fields.name === 'getItem' && JSON.stringify(r.fields).includes(key))
      ?.time;
  const bytes = records.filter((r) => r.kind === 'Steps').reduce((sum, r) => sum + r.fields.value.length, 0);
  return { ms: (at('end') - at('begin')) / 1e6, mb: bytes / 1e6 };
}
// The same replay that traceRun() makes, without the hook.
async function plain(id, flags) {
  const room = Store.temporary();
  try {
    const replay = room.instance(store.copyInstance(id, room));
    let recording;
    const recorded = (file) => {
      recording = readRecording(fs.readFileSync(file));
    };
    await capture(room, replay.url, { headless: true, replay, flags, idle: 4000, timeout: 120_000, recorded });
    return recording;
  } finally {
    room.remove();
  }
}
try {
  const id = await captureQuiet(store, `http://127.0.0.1:${server.address().port}/`, { args: ['--headless=new'] });
  const ways = {
    'without a trace': () => plain(id, []),
    'without a trace, but only interpreted': () => plain(id, ['--no-sparkplug', '--no-maglev', '--no-turbofan']),
    'every step of every script': async () => (await traceRun(store, id, { level: 'steps', megabytes: 900 })).recording,
  };
  for (const [name, replay] of Object.entries(ways)) {
    const all = [];
    for (let i = 0; i < rounds; i++) all.push(timesOf(await replay()));
    all.sort((a, b) => a.ms - b.ms);
    console.log(
      `${name}: ${Math.round(all[0].ms)} ms at best, ${Math.round(all.at(-1).ms)} at worst, ${all[0].mb.toFixed(1)} MB of steps`,
    );
  }
} finally {
  server.closeAllConnections();
  server.close();
  store.close?.();
  fs.rmSync(store.dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}
