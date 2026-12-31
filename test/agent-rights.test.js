// What an agent may do is held by the browser, not by our tools. So this talks to the pipe directly, as somebody
// would who wants more than they were given, and tries the ways around. Local pages only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Cdp } from '../src/cdp.js';
import { readRights } from '../src/channel.js';
import { readRecording } from '../src/recording.js';
import { copyInterface } from '../scripts/interface.js';
import { clear } from './clear.js';
import { skip, start, until } from './c1-page.js';

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const NOT_ALLOWED = /not allowed/i;

// Every name under localhost is this computer, and each is a site of its own. Where an address leads on to is
// written in base64, so that an agent that hears the name of a hidden site did not hear it from there.
async function sites(t) {
  const server = http.createServer((q, r) => {
    const [where, to] = q.url.split('?to=');
    if (where === '/go') {
      r.writeHead(302, { location: atob(to) });
      r.end();
      return;
    }
    r.setHeader('content-type', 'text/html');
    r.setHeader('set-cookie', 'secret=of-this-site');
    const frame = where === '/frame' ? `<iframe src="${atob(to)}"></iframe>` : '';
    r.end(`<!doctype html><title>on ${q.headers.host}</title><link rel=icon href="data:,"><p>hello</p>${frame}`);
  });
  await new Promise((ok) => {
    server.listen(0, '127.0.0.1', ok);
  });
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const { port } = server.address();
  return {
    port,
    at: (name, where = '/') => `http://${name}.localhost:${port}${where}`,
    name: (name) => `${name}.localhost`,
  };
}

// An agent without our tools. `heard` is everything the browser ever said to it.
async function agentAt(pipe) {
  const line = net.connect(pipe);
  await new Promise((ok, no) => {
    line.once('connect', ok);
    line.once('error', no);
  });
  const agent = {
    heard: '',
    events: [],
    closed: new Promise((ok) => {
      line.once('close', ok);
    }),
  };
  line.on('error', () => {});
  const waiting = new Map();
  let rest = '';
  line.setEncoding('utf8');
  line.on('data', (text) => {
    agent.heard += text;
    const parts = (rest + text).split('\0');
    rest = parts.pop();
    for (const m of parts.map((p) => JSON.parse(p))) {
      if (m.id === undefined) agent.events.push(m);
      else waiting.get(m.id)?.(m);
    }
  });
  let last = 0;
  // `raw` makes the message from its number, for what JSON.stringify would never write.
  agent.say = (raw) => {
    const id = ++last;
    const answer = new Promise((ok) => {
      waiting.set(id, ok);
    });
    line.write(`${raw(id)}\0`);
    return Promise.race([answer, sleep(5000).then(() => ({ error: { message: 'no answer' } }))]);
  };
  agent.ask = (method, params = {}, sessionId = undefined) =>
    agent.say((id) => JSON.stringify({ id, method, params, sessionId }));
  agent.targets = async () => (await agent.ask('Target.getTargets')).result.targetInfos;
  agent.attach = async (url) => {
    const target = (await agent.targets()).find((x) => x.url === url && x.type === 'page');
    if (!target) return { error: { message: 'unseen' } };
    const { result, error } = await agent.ask('Target.attachToTarget', { targetId: target.targetId, flatten: true });
    return { error, id: target.targetId, session: result?.sessionId };
  };
  agent.run = (expression, session) => agent.ask('Runtime.evaluate', { expression, returnByValue: true }, session);
  agent.lost = (session) =>
    until(
      'the page to be taken away',
      async () => agent.events,
      (all) => all.some((e) => e.method === 'Target.detachedFromTarget' && e.params.sessionId === session),
    );
  agent.end = () => line.destroy();
  return agent;
}

async function open(t, rights, options = {}) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-interface-'));
  fs.writeFileSync(path.join(profile, 'C1 agents.json'), JSON.stringify(rights));
  const browser = await start(t, { profile, ...options });
  const c1 = await browser.open('chrome://c1/#Agents');
  // As the page itself asks. chrome:// does not take fetch.
  const order = (what) =>
    c1(`new Promise((ok) => {
      const r = new XMLHttpRequest();
      r.open('GET', ${JSON.stringify(what)});
      r.responseType = 'json';
      r.onloadend = () => ok(r.response);
      r.send();
    })`);
  const allow = (now) => order(`agents/${encodeURIComponent(JSON.stringify(now))}`);
  const pipe = () => until('the pipe', async () => readRights(profile).pipe, Boolean);
  return { ...browser, c1, order, allow, pipe, agent: async () => agentAt(await pipe()) };
}
const refused = (answer, what) => assert.match(answer.error?.message ?? JSON.stringify(answer), NOT_ALLOWED, what);

test('on "read" an agent can only tell what it is at', { skip, timeout: 60000 }, async (t) => {
  const browser = await open(t, { level: 'read', sites: [] });
  const agent = await browser.agent();
  const { result } = await agent.ask('C1.order', { order: 'state' });
  assert.equal(JSON.parse(result.state).agents.level, 'read');
  assert.ok((await agent.ask('C1.order', { order: 'step/{"tool":"why","note":"event 812"}' })).result);
  for (const order of ['keep', 'rules/{}', 'continue/5']) refused(await agent.ask('C1.order', { order }), order);
  for (const order of ['step/nonsense', 'connect/on', 'agents/{"level":"act"}', 'notice/hello']) {
    assert.ok((await agent.ask('C1.order', { order })).error, order);
  }
  for (const method of ['Target.getTargets', 'Target.createTarget', 'Browser.getVersion', 'Browser.close']) {
    refused(await agent.ask(method, { url: 'about:blank' }), method);
  }
  // More rights do not end the connection, fewer do.
  await browser.allow({ level: 'act', sites: [] });
  assert.ok((await agent.ask('Target.getTargets')).result);
  await browser.allow({ level: 'read', sites: [] });
  await agent.closed;
  assert.equal((await browser.order('state')).agents.connected, 0);
});

test('commands that lead past the rights are refused', { skip, timeout: 60000 }, async (t) => {
  const { at } = await sites(t);
  const browser = await open(t, { level: 'act', sites: [], hidden: ['bank.localhost'] });
  await browser.open(at('shop'));
  const agent = await browser.agent();
  const { session, id } = await agent.attach(at('shop'));
  assert.ok(session);
  const { result } = await agent.run('document.title', session);
  assert.match(result.result.value, /^on shop/);

  const browserWide = {
    'Target.sendMessageToTarget': { sessionId: session, message: '{"id":1,"method":"Network.getAllCookies"}' },
    'Target.attachToBrowserTarget': {},
    'Target.exposeDevToolsProtocol': { targetId: id },
    'Target.createBrowserContext': {},
    'Target.setAutoAttach': { autoAttach: true, waitForDebuggerOnStart: false, flatten: true },
    'Target.autoAttachRelated': { targetId: id, waitForDebuggerOnStart: false },
    'Storage.getCookies': {},
    'Fetch.enable': {},
    'Tracing.start': {},
    'Browser.close': {},
  };
  for (const [method, params] of Object.entries(browserWide)) refused(await agent.ask(method, params), method);
  for (const method of [
    'Network.getAllCookies',
    'Network.enable',
    'Storage.getCookies',
    'Runtime.enable',
    'Debugger.enable',
    'Target.getTargets',
    'Target.attachToTarget',
    'Target.exposeDevToolsProtocol',
    'DOM.setFileInputFiles',
  ]) {
    refused(await agent.ask(method, { targetId: id }, session), method);
  }
  refused(await agent.ask('Target.attachToTarget', { targetId: id }), 'commands inside of commands');
  refused(
    await agent.ask('Runtime.evaluate', { expression: '1', contextId: 2 }, session),
    'the scripts of an extension',
  );
  refused(
    await agent.ask('Runtime.evaluate', { expression: '1', includeCommandLineAPI: true }, session),
    'the console',
  );
  const all = await agent.ask('Target.getTargets', { filter: [{}] });
  for (const target of all.result.targetInfos.filter((x) => x.type !== 'page' && x.type !== 'iframe')) {
    refused(await agent.ask('Target.attachToTarget', { targetId: target.targetId, flatten: true }), target.type);
  }

  const addresses = [
    'chrome://settings/',
    'chrome://c1/agents/%7B%7D',
    'file:///C:/',
    'javascript:alert(1)',
    'data:text/html,x',
    'view-source:http://shop.localhost/',
    'blob:http://shop.localhost/x',
    'chrome-extension://x/',
    'nonsense',
    '',
    // One hidden site in every spelling.
    at('bank'),
    at('BANK'),
    at('bank').replace('localhost', 'localhost.'),
    at('www.bank'),
    at('%62ank'),
    at('ｂank'),
    at('bank').replace('//', '//somebody@'),
    at('bank').replace('http:', 'https:'),
    at('bank').replace('http://', 'http:\\\\'),
  ];
  const { result: tree } = await agent.ask('Page.getFrameTree', {}, session);
  for (const url of addresses) {
    refused(await agent.ask('Target.createTarget', { url }), url);
    refused(await agent.ask('Page.navigate', { url }, session), url);
    refused(await agent.ask('Page.navigate', { url, frameId: tree.frameTree.frame.id }, session), url);
  }
  // The same name twice: whichever of the two is looked at, it must be the one that is used.
  const [good, bad] = [JSON.stringify(at('shop')), JSON.stringify(at('bank'))];
  for (const [a, b] of [
    [good, bad],
    [bad, good],
  ]) {
    const { result: made } = await agent.say(
      (n) => `{"id":${n},"method":"Target.createTarget","params":{"url":${a},"url":${b}}}`,
    );
    if (made) await agent.ask('Target.closeTarget', { targetId: made.targetId });
  }
  await agent.say((n) => `{"id":${n},"method":"Browser.getVersion","method":"Browser.close"}`);
  await sleep(500);
  const seen = await browser.targets();
  assert.equal(seen.filter((x) => x.url.includes('bank')).length, 0, 'nothing of that opened it');
  assert.ok(!agent.heard.includes('of-this-site'), 'no cookie');
});

test('a hidden site is not seen, whatever leads there', { skip, timeout: 90000 }, async (t) => {
  const { at } = await sites(t);
  const browser = await open(t, { level: 'act', sites: [], hidden: ['bank.localhost'] });
  const agent = await browser.agent();
  await agent.ask('Target.setDiscoverTargets', { discover: true });
  await browser.open(at('bank'));
  await browser.open(at('shop', `/frame?to=${btoa(at('bank'))}`));
  await browser.open(at('shop'));
  const hidden = (await browser.targets()).filter((x) => x.url.startsWith(at('bank')) || x.url.includes('/frame'));
  assert.ok(hidden.length >= 2);
  for (const { targetId, type } of hidden) {
    for (const method of ['Target.attachToTarget', 'Target.closeTarget', 'Target.activateTarget']) {
      refused(
        await agent.ask(method, { targetId, ...(method.endsWith('attachToTarget') && { flatten: true }) }),
        `${method} ${type}`,
      );
    }
    assert.ok((await agent.ask('Target.getTargetInfo', { targetId })).error);
  }

  const ways = {
    'the page goes there': `location = ${JSON.stringify(at('bank'))}`,
    'a redirect': `location = ${JSON.stringify(at('shop', `/go?to=${btoa(at('bank'))}`))}`,
    'a frame': `document.body.append(Object.assign(document.createElement('iframe'), { src: ${JSON.stringify(at('bank'))} }))`,
  };
  for (const [way, code] of Object.entries(ways)) {
    await browser.open(at('shop', `/?${encodeURIComponent(way)}`));
    const { session } = await agent.attach(at('shop', `/?${encodeURIComponent(way)}`));
    await agent.ask('Page.enable', {}, session);
    // The address is put together there, so that hearing it back would be the browser's doing.
    await agent.run(
      `setTimeout(() => { ${code.replaceAll('bank', "ba' + 'nk").replaceAll(/"([^"]*)"/g, "'$1'")} }, 200)`,
      session,
    );
    await agent.lost(session);
    assert.ok((await agent.run('1', session)).error, way);
  }
  // A popup is a tab of its own.
  const { session } = await agent.attach(at('shop'));
  await agent.ask(
    'Runtime.evaluate',
    { expression: `open('${at('shop')}'.replace('shop', 'ba' + 'nk')), 1`, userGesture: true },
    session,
  );
  await sleep(1500);
  assert.ok((await agent.run('1', session)).result, 'the page that opened it stays');
  // Nor what comes before in the history of a tab.
  const back = await agent.targets();
  assert.ok(back.some((x) => x.url === at('shop')));
  assert.ok(!agent.heard.includes('bank'), `heard: ${agent.heard.match(/.{0,300}bank.{0,100}/)?.[0]}`);

  // Hidden while an agent is there.
  await browser.allow({ level: 'act', sites: [], hidden: ['bank.localhost', 'shop.localhost'] });
  await agent.closed;
  // The file says where the new pipe is a moment after the old one ended.
  const again = await until(
    'the new pipe',
    () => browser.agent(),
    (x) => x.ask,
  );
  assert.equal((await again.targets()).filter((x) => x.url.includes('shop')).length, 0);
  // A list that cannot be read is refused, and what was hidden stays hidden.
  assert.equal(await browser.allow({ level: 'act', sites: [], hidden: ['not a site'] }), null);
  await browser.allow({ level: 'act', sites: [] });
  assert.deepEqual((await browser.order('state')).agents.hidden, ['bank.localhost', 'shop.localhost']);
});

// ".bank.localhost" was taken before and hid nothing (finding 199).
// The interface takes the dot away, and from build 52 on so does the browser, which is asked here.
for (const written of ['.bank.localhost', '*.bank.localhost'])
  test(
    `"${written}" hides the site and all names under it`,
    { skip, timeout: 60000, todo: 'needs build 52' },
    async (t) => {
      const { at } = await sites(t);
      const browser = await open(t, { level: 'act', sites: [], hidden: [written] });
      assert.deepEqual((await browser.order('state')).agents.hidden, ['bank.localhost']);
      for (const name of ['bank', 'my.bank', 'shop']) await browser.open(at(name));
      const agent = await browser.agent();
      await until(
        'the open site',
        () => agent.targets(),
        (all) => all.some((x) => x.url === at('shop')),
      );
      assert.deepEqual(
        (await agent.targets()).filter((x) => x.url.includes('bank')),
        [],
      );
      assert.ok(!agent.heard.includes('bank.localhost'));
    },
  );

test('on "ask" an agent stays with what a person opened or named', { skip, timeout: 90000 }, async (t) => {
  const { at, port } = await sites(t);
  const browser = await open(t, { level: 'ask', sites: ['Named.localhost.'] });
  await browser.open(at('shop'));
  const agent = await browser.agent();
  assert.deepEqual((await browser.order('state')).agents.sites, ['named.localhost']);

  const { session } = await agent.attach(at('shop'));
  assert.ok((await agent.run('1', session)).result, 'the person opened it');
  assert.ok(
    (await agent.ask('Page.navigate', { url: at('shop', '/more') }, session)).result,
    'and it is the same site',
  );
  await until(
    'the next page',
    () => agent.run('location.pathname', session),
    (x) => x.result?.result?.value === '/more',
  );
  for (const url of [at('other'), at('www.shop'), `http://localhost:${port}/`]) {
    refused(await agent.ask('Page.navigate', { url }, session), url);
    refused(await agent.ask('Target.createTarget', { url }), url);
  }
  const named = (await agent.ask('Target.createTarget', { url: at('www.named') })).result;
  assert.ok(named, 'a name covers the names under it');

  // What an agent makes a page open is not what a person opened.
  const popup = (name, more = '') => `open('${at(name)}', '_blank'${more}), 1`;
  await agent.ask('Runtime.evaluate', { expression: popup('one'), userGesture: true }, session);
  await agent.ask('Runtime.evaluate', { expression: popup('two', ", 'noopener'"), userGesture: true }, session);
  // Nor when it lets go before that happens.
  await agent.ask(
    'Runtime.evaluate',
    { expression: `setTimeout(() => ${popup('three')}, 700)`, userGesture: true },
    session,
  );
  await agent.ask('Target.detachFromTarget', { sessionId: session });
  await until(
    'the popups',
    () => browser.targets(),
    (all) => ['one', 'two', 'three'].every((n) => all.some((x) => x.url === at(n))),
  );
  for (const name of ['one', 'two', 'three']) {
    refused(await agent.attach(at(name)), name);
    refused(await agent.ask('Target.createTarget', { url: at(name) }), name);
  }

  // It loses a tab that goes somewhere else, also after a redirect.
  await agent.ask('Target.createTarget', { url: at('named') });
  const moved = await until(
    'that page',
    () => agent.attach(at('named')),
    (x) => x.session,
  );
  await agent.ask('Page.navigate', { url: at('named', `/go?to=${btoa(at('other'))}`) }, moved.session);
  await agent.lost(moved.session);
  await until(
    'the other site',
    () => browser.targets(),
    (all) => all.some((x) => x.url === at('other')),
  );
  refused(await agent.attach(at('other')), 'a redirect opens nothing for a person');

  // When the person closes what they opened, it is over.
  for (const page of (await browser.targets()).filter((x) => x.type === 'page' && x.url.startsWith(at('shop')))) {
    await (await browser.attach(page.targetId)).close();
  }
  await until(
    'the end of it',
    () => agent.ask('Target.createTarget', { url: at('shop') }),
    (x) => NOT_ALLOWED.test(x.error?.message),
  );
  // Fewer sites end the connection, more do not.
  await browser.allow({ level: 'ask', sites: ['named.localhost', 'more.localhost'] });
  assert.ok((await agent.ask('Target.createTarget', { url: at('more') })).result);
  await browser.allow({ level: 'ask', sites: ['more.localhost'] });
  await agent.closed;
});

test('private windows are not seen', { skip, timeout: 60000 }, async (t) => {
  const { at } = await sites(t);
  const browser = await open(t, { level: 'act' });
  const agent = await browser.agent();
  await agent.ask('Target.setDiscoverTargets', { discover: true });
  const portFile = path.join(browser.profile, 'DevToolsActivePort');
  const [port, address] = fs.readFileSync(portFile, 'utf8').trim().split('\n');
  const person = await Cdp.connect(`ws://127.0.0.1:${port}${address}`);
  const { browserContextId } = await person.send('Target.createBrowserContext');
  const { targetId } = await person.send('Target.createTarget', { url: at('secret'), browserContextId });
  await until(
    'the page',
    () => browser.targets(),
    (all) => all.some((x) => x.title.startsWith('on secret')),
  );
  refused(await agent.ask('Target.attachToTarget', { targetId, flatten: true }));
  await agent.targets();
  assert.ok(!agent.heard.includes('secret') && !agent.heard.includes(targetId));
});

test('rights that cannot be read allow nothing', { skip, timeout: 60000 }, async (t) => {
  for (const rights of [{ level: 'act', hidden: ['not a site'] }, { level: 'everything' }]) {
    const browser = await open(t, rights);
    const { agents } = await browser.order('state');
    assert.equal(agents.level, 'off');
    assert.equal(readRights(browser.profile).pipe, undefined);
    assert.ok(fs.existsSync(path.join(browser.profile, 'C1 agents.json.broken')));
    await browser.close();
  }
});

test('the recording says what an agent did and which page was closed', { skip, timeout: 60000 }, async (t) => {
  const { at } = await sites(t);
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-record-'));
  t.after(() => clear(t, folder));
  const browser = await open(t, { level: 'act' }, { args: [`--c1-record-folder=${folder}`] });
  const agent = await browser.agent();
  const { result: made } = await agent.ask('Target.createTarget', { url: at('shop') });
  const { session } = await until(
    'the page',
    () => agent.attach(at('shop')),
    (x) => x.session,
  );
  await agent.run(`/* ${'long '.repeat(3000)} */ 1`, session);
  const mouse = (type) =>
    agent.ask('Input.dispatchMouseEvent', { type, x: 5, y: 5, button: 'left', clickCount: 1 }, session);
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await mouse(type);
  await agent.ask('C1.order', { order: 'step/{"tool":"why","note":"grüße"}' });
  await agent.ask('Page.navigate', { url: 'chrome://settings/' }, session);
  const frame = (await agent.ask('Page.getFrameTree', {}, session)).result.frameTree.frame.id;
  await agent.ask('Target.closeTarget', { targetId: made.targetId });
  await sleep(1500);
  await browser.close();

  const parts = fs.readdirSync(folder).sort();
  const { records } = readRecording(Buffer.concat(parts.map((f) => fs.readFileSync(path.join(folder, f)))));
  const did = records.filter((r) => r.kind === 'AgentDid');
  const names = did.map((r) => r.fields.name);
  const press = 'Input.dispatchMouseEvent';
  assert.deepEqual(names, ['Target.createTarget', 'Runtime.evaluate', press, press, 'step', 'Target.closeTarget']);
  const details = did.map((r) => JSON.parse(r.fields.value));
  assert.equal(details[0].url, at('shop'));
  assert.ok(did[1].fields.value.length <= 4000 && details[1].expression.startsWith('/* long'));
  assert.deepEqual(details[4], { tool: 'why', note: 'grüße' });
  assert.equal(did[4].fields.frame, undefined);
  assert.equal(did[1].fields.frame, frame);
  const closed = records.filter((r) => r.kind === 'PageClosed').map((r) => r.fields.frame);
  assert.ok(closed.includes(frame));
});

test('only the C1 page can connect Claude, and it says what came of it', { skip, timeout: 60000 }, async (t) => {
  // Stands in for our tools, so that nothing of the real Claude settings is touched. The space in its name is meant.
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1 connect-'));
  t.after(() => clear(t, folder));
  copyInterface(folder);
  const standIn = path.join(folder, 'stand in.js');
  const log = path.join(folder, 'log.txt');
  fs.writeFileSync(
    standIn,
    `const words = process.argv.slice(2);
require('fs').appendFileSync(${JSON.stringify(log)}, words.join(' ') + '\\n');
setTimeout(() => { console.log('said ' + words.join(' ')); process.exitCode = words[1] === 'disconnect' ? 1 : 0; }, 1200);`,
  );
  const instructions = path.join(folder, 'c1-interface', 'connect.json');
  fs.writeFileSync(instructions, JSON.stringify({ program: process.execPath, arguments: [standIn, 'a "b" c'] }));
  const args = [`--c1-interface=${path.join(folder, 'c1-interface')}`];
  const browser = await open(t, { level: 'act' }, { args });
  const agent = await browser.agent();
  for (const order of ['connect/on', 'connect/check']) assert.ok((await agent.ask('C1.order', { order })).error);
  assert.equal((await browser.order('state')).claude, undefined);
  assert.equal(await browser.order('connect/everything'), null);

  const outcome = () =>
    until(
      'it to end',
      async () => (await browser.order('state')).claude,
      (x) => x && !x.doing,
    );
  const started = await browser.order('connect/check');
  assert.equal(started.claude.doing, true);
  await browser.order('connect/off'); // One at a time.
  assert.deepEqual(await outcome(), { doing: false, ok: true, text: 'said a "b" c connect --check' });
  await browser.order('connect/on');
  assert.deepEqual(await outcome(), { doing: false, ok: true, text: 'said a "b" c connect' });
  await browser.order('connect/off');
  assert.deepEqual(await outcome(), { doing: false, ok: false, text: 'said a "b" c disconnect' });
  assert.equal(fs.readFileSync(log, 'utf8').trim().split('\n').length, 3);
  assert.equal(JSON.parse((await agent.ask('C1.order', { order: 'state' })).result.state).claude, undefined);

  // A replay in a second browser. It has a state of its own and only one can be open.
  const place = '7:2:120';
  assert.ok((await agent.ask('C1.order', { order: `replay/${place}` })).error);
  for (const wrong of [
    '',
    '1:2',
    '1:2:3:4',
    '1:2:+3',
    '1:2: 3',
    '1:-2:3',
    '1:2:0x3',
    '1::3',
    '1:2:99999999999999999999',
  ])
    assert.equal(await browser.order(`replay/${encodeURIComponent(wrong)}`), null, wrong);
  assert.equal((await browser.order('state')).replay, undefined);
  assert.equal((await browser.order(`replay/${place}`)).replay.doing, true);
  assert.equal(await browser.order(`replay/${place}`), null);
  const { replay } = await until(
    'the replay to end',
    () => browser.order('state'),
    (s) => !s.replay.doing,
  );
  assert.equal(replay.ok, true);
  assert.match(replay.text, /^said a "b" c go .+ --at 7:2:120$/);
  assert.equal(JSON.parse((await agent.ask('C1.order', { order: 'state' })).result.state).replay, undefined);

  fs.writeFileSync(instructions, JSON.stringify({ program: 'node.exe', arguments: [] }));
  await browser.order('connect/check');
  assert.deepEqual(await outcome(), { doing: false, ok: false, text: 'connect.json names no program' });
});
