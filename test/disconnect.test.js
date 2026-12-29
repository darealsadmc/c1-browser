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
