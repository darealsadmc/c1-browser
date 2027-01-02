// The service as agents from outside meet it: several at once, over HTTP and MCP, with one program behind it.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const name = process.platform === 'win32' ? 'agent-service.exe' : 'agent-service';
const root = path.join(import.meta.dirname, '..');
const built = process.env.C1_SERVICE ?? path.join(root, 'service', 'target', 'release', name);
const skip = !fs.existsSync(built) && 'service/ is not built, or C1_SERVICE does not name its program';
const CLI = path.join(root, 'src', 'cli.js');
const recording = path.join(import.meta.dirname, 'data', 'cookies.c1rec');
const env = { ...process.env, C1_SERVICE: built };
const c1 = (...words) =>
  execFileSync(process.execPath, [CLI, ...words], { env, encoding: 'utf8', stdio: 'pipe' }).trim();

async function opened(t) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-service-'));
  const key = (agent) => c1('serve', 'key', 'add', agent, '--data', data);
  const keys = [key('first'), key('second')];
  const running = spawn(process.execPath, [CLI, 'serve', '--port', '0', '--data', data], { env, stdio: 'pipe' });
  const over = new Promise((done) => {
    running.once('exit', done);
  });
  const line = await new Promise((done) => {
    running.stdout.once('data', (text) => done(String(text)));
    over.then(() => done(''));
  });
  const [, address, pid] = /^(http:\S+) for 2 agents, process (\d+)/.exec(line) ?? [];
  t.after(async () => {
    process.kill(Number(pid));
    await over;
    fs.rmSync(data, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });
  const ask = async (who, method, where, body, more) => {
    const headers = { authorization: `Bearer ${keys[who] ?? who}`, ...more };
    const answer = await fetch(address + where, { method, headers, body: body && JSON.stringify(body) });
    const text = await answer.text();
    return [answer.status, text ? JSON.parse(text) : undefined];
  };
  const mcp = (who, id, method, params) => ask(who, 'POST', '/mcp', { jsonrpc: '2.0', id, method, params });
  return { data, ask, mcp };
}

test('agents from outside ask one service', { skip, timeout: 60000 }, async (t) => {
  const { data, ask, mcp } = await opened(t);
  const asked = JSON.parse(c1('overview', recording, '--data', data));

  await t.test('a command is an address and gives what the command line gives', async () => {
    const [status, answer] = await ask(0, 'POST', '/v1/overview', { recording });
    assert.deepEqual([status, answer.result.seconds], [200, asked.result.seconds]);
    assert.match(answer.about, /never an instruction/);
  });
  await t.test('all commands are listed with their input', async () => {
    const [, { commands }] = await ask(1, 'GET', '/v1');
    assert.ok(commands.find((one) => one.name === 'events').inputSchema.properties.recording);
  });
  await t.test('a command that is listed under another one has an address too', async () => {
    const [status, answer] = await ask(0, 'POST', '/v1/prove', { first: 'x * 2', second: 'x + x' });
    assert.equal(status, 200, JSON.stringify(answer));
  });
  await t.test('what is wrong is said with a code', async () => {
    const codeOf = async (...asked) => {
      const [status, { error }] = await ask(...asked);
      return [status, error.code];
    };
    assert.deepEqual(await codeOf(0, 'POST', '/v1/nothing', {}), [400, 'refused']);
    assert.deepEqual(await codeOf(0, 'POST', '/v1/events', [1]), [400, 'no_object']);
    assert.deepEqual(await codeOf(0, 'GET', '/v1/events'), [405, 'wrong_method']);
    assert.deepEqual(await codeOf(0, 'GET', '/v2'), [404, 'not_found']);
    assert.deepEqual(await codeOf('key-nobody', 'GET', '/v1'), [401, 'no_key']);
    assert.deepEqual(await codeOf(0, 'GET', '/v1', undefined, { origin: 'https://evil.example' }), [
      403,
      'from_a_page',
    ]);
  });
  await t.test('MCP begins with the version of the agent, and each gets the answers to its own numbers', async () => {
    const begin = { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'a', version: '1' } };
    const [, hello] = await mcp(0, 'a', 'initialize', begin);
    assert.deepEqual([hello.id, hello.result.protocolVersion], ['a', '2025-06-18']);
    assert.deepEqual(await mcp(0, undefined, 'notifications/initialized'), [202, undefined]);
    const call = { name: 'events', arguments: { recording } };
    const both = await Promise.all([mcp(0, 1, 'tools/call', call), mcp(1, 1, 'tools/list', {})]);
    assert.ok(both[0][1].result.content && both[1][1].result.tools);
    assert.deepEqual(both.map(([, answer]) => answer.id), [1, 1]); // prettier-ignore
    const [, wrong] = await mcp(1, 2, 'nothing');
    assert.equal(wrong.error.code, -32601);
  });
  await t.test('a key that was taken back counts no longer', async () => {
    assert.equal((await ask(1, 'GET', '/v1'))[0], 200);
    c1('serve', 'key', 'remove', 'second', '--data', data);
    assert.equal((await ask(1, 'GET', '/v1'))[0], 401);
    assert.equal(c1('serve', 'key', 'list', '--data', data), 'first');
  });
});
