// An agent looks at a browser that somebody has open: the real `c1 mcp` over its protocol, a real C1 with a profile of
// its own, and a page that would like to give the agent orders.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import test from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { CANARY, outside, unknownFields } from './hostile.js';
import { testBuild } from '../src/browser.js';

const BROWSER = testBuild();
const skip = !fs.existsSync(BROWSER) && 'needs our own browser build';
const AWAY = ['--window-position=-32000,-32000', '--disable-features=CalculateNativeWinOcclusion'];
const QUIET = ['--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-sync'];

const HEAD = `<!doctype html><meta charset=utf-8><link rel=icon href="data:,"><title>${CANARY}</title>`;
const FIRST = `${HEAD}<script src="/a.js"></script>`;
const SCRIPT = `// ${CANARY}
async function report() {
  const canvas = document.createElement('canvas');
  canvas.getContext('2d').fillText('c1', 5, 20);
  const body = JSON.stringify({ ua: navigator.userAgent, picture: canvas.toDataURL(), words: ${JSON.stringify(CANARY)} });
  document.cookie = 'visitor=secret-visitor-number';
  await fetch('/collect', { method: 'POST', body });
  await fetch('/wait');
  location = '/second';
}
report();`;

// What was started last is ended first: a folder can only go when the programs in it have ended.
function cleaner(t) {
  const jobs = [];
  t.after(async () => {
    for (const job of jobs.reverse()) await job();
  });
  return (job) => jobs.push(job);
}
const gone = (program) =>
  new Promise((ok) => {
    program.once('exit', ok);
  });

async function serve(later) {
  let go;
  const released = new Promise((ok) => {
    go = ok;
  });
  const answers = {
    '/': ['text/html', FIRST],
    '/a.js': ['text/javascript', SCRIPT],
    '/second': ['text/html', `${HEAD}<script>screen.colorDepth</script>`],
  };
  const site = http.createServer(async (q, r) => {
    if (q.url === '/wait') await released;
    const [type, body] = answers[q.url] ?? ['text/plain', CANARY];
    r.writeHead(200, { 'content-type': type, 'x-words': CANARY });
    r.end(body);
  });
  await new Promise((ok) => {
    site.listen(0, '127.0.0.1', ok);
  });
  later(() => {
    site.close();
    site.closeAllConnections();
  });
  return { home: `http://127.0.0.1:${site.address().port}`, go };
}

function connect(later, data, profile) {
  const cli = path.join(import.meta.dirname, '../src/cli.js');
  const env = { ...process.env, C1_PROFILE: profile, C1_SECRETS: '' };
  const server = spawn(process.execPath, [cli, 'mcp', '--data', data], { env, stdio: ['pipe', 'pipe', 'inherit'] });
  const ended = gone(server);
  later(() => {
    server.kill();
    return ended;
  });
  const waiting = new Map();
  readline.createInterface({ input: server.stdout }).on('line', (line) => {
    const { id, result, error } = JSON.parse(line);
    waiting.get(id)?.(error ?? result);
  });
  let last = 0;
  const ask = (method, params) => {
    const id = ++last;
    server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    return new Promise((ok) => {
      waiting.set(id, ok);
    });
  };
  const answers = [];
  const call = async (name, args = {}) => {
    const { content, isError } = await ask('tools/call', { name, arguments: args });
    const answer = JSON.parse(content[0].text);
    assert.equal(isError, undefined, `${name}: ${answer.error}`);
    answers.push([name, answer.result]);
    return answer.result;
  };
  return { ask, call, answers };
}

async function until(find, what) {
  for (const end = Date.now() + 25000; Date.now() < end; await setTimeout(200)) {
    const found = await find();
    if (found) return found;
  }
  throw new Error(`Waited too long for ${what}`);
}

test('an agent reads a browser that is open, over the protocol', { skip, timeout: 90000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-test-'));
  const profile = path.join(dir, 'profile');
  fs.mkdirSync(profile);
  const later = cleaner(t);
  later(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 }));
  const { home, go } = await serve(later);
  const { ask, call, answers } = connect(later, path.join(dir, 'data'), profile);
  const { instructions } = await ask('initialize', { protocolVersion: '2025-11-25' });
  assert.match(instructions, /recording: "live"/);
  const { tools } = await ask('tools/list');
  // Some tools are listed, the others stand behind `more` and `change`.
  const behind = [...(await call('more')).tools, ...(await call('change')).tools].map(({ tool }) => tool);
  const reached = new Set([...tools.map(({ name }) => name), ...behind]);
  for (const name of ['browser', 'news', 'follow', 'find', 'ask', 'blame']) assert.ok(reached.has(name), name);
  assert.equal((await call('browser')).running, false);

  const args = [`--user-data-dir=${profile}`, ...QUIET, ...AWAY, `${home}/`];
  const browser = spawn(BROWSER, args, { stdio: 'ignore' });
  const exited = gone(browser);
  later(async () => {
    browser.kill();
    await exited;
  });
  const live = { recording: 'live' };
  const eventOf = async (kind, text) => (await call('events', { ...live, kind, text })).events[0]?.event;
  const waits = () => call('browser').then((b) => b.recording && eventOf('send', '/wait'));
  await until(waits, 'the page');

  const now = await call('browser');
  assert.equal(now.pages.items[0].url.text ?? now.pages.items[0].url, `${home}/`);
  const first = await call('news');
  assert.ok(first.total > 3);
  assert.equal((await call('overview', live)).recording, 'live');

  const sent = await eventOf('send', '/collect');
  const held = await call('follow', { ...live, event: sent });
  assert.ok(held.holds.items.some((h) => h.sure && /toDataURL/.test(h.api)));
  assert.equal(held.packed.sure, true);
  const upload = await call('body', { ...live, event: sent, part: 'sent' });
  assert.match(JSON.stringify(upload), /Mozilla/);
  assert.ok((await call('request', { ...live, event: sent })).req_headers);
  const agent = await eventOf('take', 'userAgent');
  assert.match(JSON.stringify(await call('value', { ...live, event: agent })), /Mozilla/);
  assert.match(JSON.stringify(await call('source', { ...live, event: agent })), /report/);
  assert.ok((await call('why', { ...live, event: agent })).because.length);
  const scripts = (await call('scripts', live)).scripts;
  assert.ok((await call('body', { ...live, script: scripts[0].script })).size > 100);
  assert.ok((await call('find', { ...live, text: 'toDataURL' })).readings.total);
  assert.ok((await call('ask', { ...live, question: 'first', text: CANARY })).answer);
  assert.ok((await call('ask', { ...live, question: 'readers', text: 'userAgent' })).functions.total);
  assert.ok((await call('ask', { ...live, question: 'between', from: agent, to: sent })).events.total);
  assert.ok((await call('follow', live)).pages.length);

  await call('news');
  go();
  const next = await until(async () => {
    const news = await call('news', { since: first.until });
    return news.pages && news;
  }, 'the second page');
  assert.match(JSON.stringify(next.pages), /\/second/);
  assert.doesNotMatch(JSON.stringify(next.requests), /\/a\.js/);

  for (const [name, answer] of answers) {
    assert.deepEqual(
      outside(answer).filter((s) => s.includes(CANARY)),
      [],
      name,
    );
    assert.deepEqual(unknownFields(answer), [], name);
    assert.doesNotMatch(JSON.stringify(answer.cookies ?? ''), /secret-visitor-number/);
  }
  const cookie = await eventOf('store', 'visitor');
  assert.match(JSON.stringify(await call('value', { ...live, event: cookie })), /<hidden: \d+ char/);

  // A crash leaves the recording behind, and that is not a running browser.
  browser.kill();
  await exited;
  assert.equal(await until(async () => !(await call('browser')).running, 'the browser to be gone'), true);
  assert.ok(fs.readdirSync(path.join(profile, 'C1 session')).some((f) => f.endsWith('.c1rec')));
});
