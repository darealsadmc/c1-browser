// "Replay to here", from the button in the C1 page of one browser to the page that stands still in a second one.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { copyInterface } from '../scripts/interface.js';
import { serve, skip, start, until } from './c1-page.js';

const SITE = {
  '/': ['text/html', '<!doctype html><title>t</title><link rel=icon href="data:,"><script src="/s.js"></script>'],
  '/s.js': [
    'text/javascript',
    `const seen = [];
for (let i = 0; i < 4; i++) seen.push(navigator.hardwareConcurrency);
seen.push(screen.width);
setTimeout(() => { document.title = 'done'; }, 100);`,
  ],
};
// Runs the real program and writes down what it says. A person would close the window; here it closes when `end`
// appears.
const between = (cli, log, end) => `import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
const words = [${JSON.stringify(cli)}, ...process.argv.slice(2)];
const child = spawn(process.execPath, words, { stdio: ['ignore', 'pipe', 'pipe'] });
for (const out of [child.stdout, child.stderr]) out.on('data', (d) => fs.appendFileSync(${JSON.stringify(log)}, d));
const timer = setInterval(() => {
  if (fs.existsSync(${JSON.stringify(end)})) spawnSync('taskkill', ['/F', '/T', '/PID', String(child.pid)]);
}, 200);
child.once('exit', () => clearInterval(timer));`;

test('Replay to here opens a window that stands at the call', { skip, timeout: 90000 }, async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-here-'));
  // Whatever went wrong, the second browser has to end before its folder goes.
  t.after(async () => {
    fs.writeFileSync(end, '');
    await new Promise((r) => {
      setTimeout(r, 1500);
    });
    fs.rmSync(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });
  copyInterface(folder);
  const [program, log, end] = ['between.mjs', 'log.txt', 'end'].map((name) => path.join(folder, name));
  fs.writeFileSync(program, between(path.join(import.meta.dirname, '../src/cli.js'), log, end));
  const own = path.join(folder, 'c1-interface');
  fs.writeFileSync(path.join(own, 'connect.json'), JSON.stringify({ program: process.execPath, arguments: [program] }));

  const home = await serve(t, SITE);
  const browser = await start(t, { args: [`--c1-interface=${own}`] });
  const site = await browser.open(`${home}/`);
  await until('the page', () => site('document.title'), (s) => s === 'done'); // prettier-ignore
  const c1 = await browser.open('chrome://c1/#Trace');
  await c1(
    "{ const f = document.getElementById('find'); f.value = 'kind:take Screen.width'; f.oninput({ target: f }); }",
  );
  const row = "[...document.querySelectorAll('.row[data-id]')].find((r) => /Screen/.test(r.innerText))";
  await until('the call in the trace', () => c1(`!!${row}`), Boolean);
  await c1(`${row}.click()`);
  const button = "[...document.querySelectorAll('#detail button')].find((b) => b.textContent === 'Replay to here')";
  await until('the button', () => c1(`!!${button}`), Boolean);
  const pressed = Date.now();
  await c1(`${button}.click()`);
  const said = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '');
  await until('the replay to stand', async () => said(), (s) => /Stands at|did not come|Error/.test(s)); // prettier-ignore
  assert.match(said(), /Stands at Screen\.width, call 1/);
  t.diagnostic(`stands after ${Date.now() - pressed} ms`);

  const state = () => c1("import('./platform.js').then((p) => p.request('state'))");
  assert.equal((await state()).replay.doing, true);
  fs.writeFileSync(end, '');
  await until('the end of it', state, (s) => !s.replay.doing);
});
