// What C1 says when Claude Code does not let go of it, with a stand-in for the `claude` program.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { disconnect } from '../src/connect.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-disconnect-'));
const { PATH, APPDATA } = process.env;
test.before(() => {
  // Neither the person's Claude Code nor their desktop app is touched.
  process.env.PATH = `${dir}${path.delimiter}${PATH}`;
  process.env.APPDATA = path.join(dir, 'app');
});
test.after(() => {
  Object.assign(process.env, { PATH, APPDATA });
  fs.rmSync(dir, { recursive: true });
});

// `remove` and `get` are the exit codes of `claude mcp remove` and `claude mcp get`.
function standIn({ remove, get }) {
  const batch = `@echo off\r\nif "%2"=="remove" (\r\necho no lock 1>&2\r\nexit /b ${remove}\r\n)\r\nexit /b ${get}\r\n`;
  const shell = `#!/bin/sh\n[ "$2" = remove ] && { echo no lock >&2; exit ${remove}; }\nexit ${get}\n`;
  fs.writeFileSync(path.join(dir, 'claude.cmd'), batch);
  fs.writeFileSync(path.join(dir, 'claude'), shell, { mode: 0o755 });
}

test('a removal that failed is not called done', () => {
  standIn({ remove: 0, get: 1 });
  assert.match(disconnect(), /was removed/);
  standIn({ remove: 1, get: 1 });
  assert.equal(disconnect(), 'No Claude app had C1.');
  standIn({ remove: 1, get: 0 });
  assert.throws(disconnect, /still has C1: no lock/);
});

test('a project that still has it is named, although the removal went well', () => {
  standIn({ remove: 0, get: 0 });
  assert.throws(disconnect, /still has C1: it is registered for a project too/);
});

test('both apps are named, also when the file of the desktop app cannot be read', () => {
  const folder = path.join(dir, 'app', 'Claude');
  const file = path.join(folder, 'claude_desktop_config.json');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(file, '{ "mcpServers": ');
  standIn({ remove: 1, get: 0 });
  assert.throws(
    disconnect,
    /^Error: Claude Code still has C1: no lock\nThe Claude desktop app can still .* not valid JSON/,
  );
  standIn({ remove: 0, get: 1 });
  assert.throws(disconnect, /^Error: The Claude desktop app can still have C1/);
  assert.equal(fs.readFileSync(file, 'utf8'), '{ "mcpServers": ', 'it holds the other servers of the person');

  fs.writeFileSync(file, '{ "mcpServers": { "c1-browser": {}, "other": {} } }');
  assert.match(disconnect(), /was removed/);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers, { other: {} });
});
