// The button that connects Claude, with the real Claude Code and a configuration that is thrown away.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-claude-'));
process.env.CLAUDE_CONFIG_DIR = dir;
const { skip, start, until } = await import('./c1-page.js');
const missing = spawnSync('claude --version', { shell: true }).status !== 0 && 'Claude Code is not installed';

test('one press connects Claude, another takes it away', { skip: skip || missing, timeout: 240000 }, async (t) => {
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  // The desktop app keeps its settings in here. The claude command itself was found by its path before.
  const before = process.env.APPDATA;
  process.env.APPDATA = path.join(dir, 'app');
  fs.mkdirSync(process.env.APPDATA);
  t.after(() => {
    process.env.APPDATA = before;
  });
  const c1 = await (await start(t)).open('chrome://c1/#Agents');
  const status = () => c1("document.querySelector('[data-claude]')?.dataset.claude");
  const press = (text) =>
    c1(`[...document.querySelectorAll('button')].find((b) => b.textContent === '${text}').click()`);
  const servers = () =>
    Object.keys(JSON.parse(fs.readFileSync(path.join(dir, '.claude.json'), 'utf8')).mcpServers ?? {});
  // Each step starts Claude Code anew, which takes many seconds while the computer has other work. The browser
  // ends one after 60 seconds and says so.
  const reach = async (what, wanted) => {
    const began = performance.now();
    await until(what, status, (s) => s === wanted, 65);
    t.diagnostic(`${what}: ${Math.round((performance.now() - began) / 100) / 10} s`);
  };
  await reach('the first look', 'off');
  await press('Connect Claude');
  await reach('connected', 'on');
  assert.deepEqual(servers(), ['c1-browser']);
  await press('Disconnect');
  await reach('taken away', 'off');
  assert.deepEqual(servers(), []);
});
