// The file for the Claude desktop app: unpacked somewhere else, its server has to work by itself.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import test from 'node:test';
import { makeExtension } from '../scripts/extension.js';
import { clear } from './clear.js';
import { desk } from './desk.js';

test('the extension is whole: unpacked elsewhere it starts and answers', { timeout: 40000 }, async (t) => {
  const { verbs } = desk(t, { typed: true });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-extension-'));
  t.after(() => clear(t, dir));
  const bytes = makeExtension('C:\\C1\\data', verbs);
  assert.deepEqual(bytes, makeExtension('C:\\C1\\data', verbs), 'the same files give the same bytes');
  fs.writeFileSync(path.join(dir, 'c1.zip'), bytes);
  // Windows brings a tar that reads zip files.
  const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot, 'System32', 'tar.exe') : 'unzip';
  const { status, stderr } = spawnSync(tar, process.platform === 'win32' ? ['-xf', 'c1.zip'] : ['-q', 'c1.zip'], {
    cwd: dir,
    encoding: 'utf8',
  });
  assert.equal(status, 0, stderr);
  const about = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  assert.equal(about.tools.length, Object.keys(verbs).length);
  assert.equal(about.user_config.data.default, 'C:\\C1\\data');
  assert.ok(!fs.existsSync(path.join(dir, 'data')), 'nothing that was recorded goes along');

  const args = about.server.mcp_config.args.map((a) =>
    a.replace('${__dirname}', dir).replace('${user_config.data}', path.join(dir, 'store')),
  );
  const server = spawn(process.execPath, args, { cwd: os.tmpdir(), stdio: ['pipe', 'pipe', 'inherit'] });
  const gone = new Promise((r) => {
    server.once('exit', r);
  });
  const lines = readline.createInterface({ input: server.stdout })[Symbol.asyncIterator]();
  const ask = async (method, params) => {
    server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })}\n`);
    return JSON.parse((await lines.next()).value).result;
  };
  assert.equal(
    (await ask('initialize', { protocolVersion: '2025-11-25', capabilities: {} })).serverInfo.name,
    'c1-browser',
  );
  const { content } = await ask('tools/call', { name: 'start', arguments: {} });
  assert.match(content[0].text, /recipes/);
  assert.match((await ask('resources/read', { uri: 'ui://c1-browser/site' })).contents[0].text, /VIEWS\.request/);
  server.stdin.end();
  await gone;
});
