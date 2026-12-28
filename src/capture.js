import { launch } from './browser.js';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const J = JSON.stringify;

// Records one page load as an instance. With `replay`, every request is answered from that instance instead of the network.
export async function capture(store, url, opts = {}) {
  const { label = '', idle = 1500, timeout = 30000, manual = false, headless = false, args = [], shields = false, replay } = opts;
  const extra = replay ? ['--host-resolver-rules=MAP * ~NOTFOUND', '--js-flags=--random-seed=1'] : [];
  const browser = await launch({ headless, shields, args: [...extra, ...args] });
  const { cdp } = browser;
  const instance = store.insert('instances', { label, url, started: new Date().toISOString(), browser: browser.product, config: J({ args, shields, replayOf: replay?.id }) });
  const gap = (what, detail) => store.insert('gaps', { instance, what, detail: String(detail) });
  const targets = new Map(), live = new Map(), inflight = new Set(), pending = new Set(), sockets = new Map();
  let lastActivity = Date.now(), loaded = false;
  const track = (what, p) => { const q = p.catch(e => gap(what, e.message)).finally(() => pending.delete(q)); pending.add(q); };

  async function setup(sid, type) {
    targets.set(sid, type);
    // Each command is independent: worker targets do not implement every domain. Resume always goes last.
    const need = (m, p) => cdp.send(m, p, sid).catch(e => gap(`setup:${type}`, e.message));
    const jobs = [
      need('Network.enable', { maxTotalBufferSize: 5e8, maxResourceBufferSize: 2e8, maxPostDataSize: 5e7 }),
      need('Debugger.enable', { maxScriptsCacheSize: 5e8 }),
      need('Debugger.setSkipAllPauses', { skip: true }),
      need('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }),
    ];
    if (type === 'page' || type === 'iframe') {
      jobs.push(need('Page.enable'));
      if (replay) jobs.push(need('Fetch.enable', { patterns: [{ urlPattern: '*' }] }));
    }
    jobs.push(cdp.send('Runtime.runIfWaitingForDebugger', {}, sid).catch(() => {}));
    await Promise.all(jobs);
  }

  const serve = replay && replayer(store, replay.id);
  async function answer(p, sid) {
    const hit = serve(p.request.method, p.request.url);
    if (!hit) {
      gap('replay-miss', `${p.request.method} ${p.request.url}`);
      return cdp.send('Fetch.failRequest', { requestId: p.requestId, errorReason: 'InternetDisconnected' }, sid);
    }
    return cdp.send('Fetch.fulfillRequest', { requestId: p.requestId, ...hit }, sid);
  }

  const on = {
    'Target.attachedToTarget': (p, _s) => track('attach', setup(p.sessionId, p.targetInfo.type)),
    'Page.loadEventFired': () => { loaded = true; },
    'Fetch.requestPaused': (p, s) => track('replay', answer(p, s)),
    'Debugger.scriptParsed': (p, s) => track('script', saveScript(p, s)),
    'Network.requestWillBeSent': (p, s) => {
      const key = `${s}:${p.requestId}`;
      let r = live.get(key);
      if (!r) live.set(key, r = { hops: [], reqX: [], resX: [] });
      if (p.redirectResponse) finishHead(r, r.hops.length - 1, p.redirectResponse);
      const q = p.request;
      const id = store.insert('requests', { instance, target: targets.get(s), url: q.url + (q.urlFragment ?? ''), method: q.method, type: p.type, req_headers: J(r.reqX[r.hops.length] ?? q.headers), initiator: J(p.initiator) });
      r.hops.push(id);
      // Worker blob: loads never report completion on the page session; their source is saved as a script instead.
      if (/^https?:/.test(q.url)) inflight.add(key);
      if (q.hasPostData) {
        const parts = q.postDataEntries;
        if (parts?.length && parts.every(e => e.bytes)) store.update('requests', id, { req_body: store.put(Buffer.concat(parts.map(e => Buffer.from(e.bytes, 'base64')))) });
        else track('request-body', cdp.send('Network.getRequestPostData', { requestId: p.requestId }, s)
          .then(x => store.update('requests', id, { req_body: store.put(Buffer.from(x.postData, x.base64Encoded ? 'base64' : 'utf8')) })));
      }
    },
    // ExtraInfo carries the real wire headers (cookies included) and may arrive before or after the main event.
    'Network.requestWillBeSentExtraInfo': (p, s) => extraInfo(p, s, 'reqX', 'req_headers'),
    'Network.responseReceivedExtraInfo': (p, s) => extraInfo(p, s, 'resX', 'resp_headers'),
    'Network.responseReceived': (p, s) => { const r = live.get(`${s}:${p.requestId}`); if (r?.hops.length) finishHead(r, r.hops.length - 1, p.response); },
    'Network.loadingFinished': (p, s) => {
      const key = `${s}:${p.requestId}`, id = live.get(key)?.hops.at(-1);
      inflight.delete(key);
      if (id) track('response-body', cdp.send('Network.getResponseBody', { requestId: p.requestId }, s)
        .then(b => store.update('requests', id, { resp_body: store.put(Buffer.from(b.body, b.base64Encoded ? 'base64' : 'utf8')) }),
          e => { throw new Error(`request ${id}: ${e.message}`); }));
    },
    'Network.loadingFailed': (p, s) => {
      const key = `${s}:${p.requestId}`, id = live.get(key)?.hops.at(-1);
      inflight.delete(key);
      if (id) store.update('requests', id, { error: p.blockedReason ?? p.errorText });
    },
    'Network.webSocketCreated': (p, s) => sockets.set(`${s}:${p.requestId}`, p.url),
    'Network.webSocketFrameSent': (p, s) => frame(p, s, 'sent'),
    'Network.webSocketFrameReceived': (p, s) => frame(p, s, 'received'),
  };
  function finishHead(r, i, res) {
    store.update('requests', r.hops[i], { status: res.status, mime: res.mimeType, resp_headers: J(r.resX[i] ?? res.headers) });
  }
  function extraInfo(p, s, list, column) {
    const key = `${s}:${p.requestId}`;
    let r = live.get(key);
    if (!r) live.set(key, r = { hops: [], reqX: [], resX: [] });
    const i = r[list].push(p.headers) - 1;
    if (r.hops[i]) store.update('requests', r.hops[i], { [column]: J(p.headers) });
  }
  function frame(p, s, direction) {
    const { opcode, payloadData } = p.response;
    store.insert('frames', { instance, url: sockets.get(`${s}:${p.requestId}`), direction, opcode, body: store.put(Buffer.from(payloadData, opcode === 1 ? 'utf8' : 'base64')) });
  }
  async function saveScript(p, s) {
    const x = await cdp.send('Debugger.getScriptSource', { scriptId: p.scriptId }, s);
    const wasm = p.scriptLanguage === 'WebAssembly';
    // No URL plus a creation stack means the engine compiled it from a string: eval, Function, or a string timer.
    const kind = wasm ? 'wasm' : p.url.startsWith('blob:') ? 'blob' : p.url.startsWith('data:') ? 'data' : p.url ? 'url' : p.stackTrace ? 'eval' : 'anonymous';
    store.insert('scripts', { instance, target: targets.get(s), url: p.url, kind, hash: store.put(wasm ? Buffer.from(x.bytecode, 'base64') : Buffer.from(x.scriptSource)), stack: p.stackTrace && J(p.stackTrace) });
  }
  cdp.onEvent((m, p, s) => {
    if (!on[m]) return;
    lastActivity = Date.now();
    try { on[m](p, s); } catch (e) { gap(m, e.message); }
  });

  try {
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    await setup(sessionId, 'page');
    const nav = await cdp.send('Page.navigate', { url }, sessionId);
    if (nav.errorText) gap('navigate', nav.errorText);
    if (manual) await cdp.closed;
    else {
      const end = Date.now() + timeout;
      while (Date.now() < end && !((loaded || nav.errorText) && !inflight.size && !pending.size && Date.now() - lastActivity > idle)) await sleep(50);
      if (Date.now() >= end) gap('timeout', `page still active after ${timeout}ms (${inflight.size} requests open)`);
      const { cookies } = await cdp.send('Storage.getCookies');
      store.update('instances', instance, { cookies: J(cookies) });
    }
    await Promise.race([Promise.all(pending), sleep(5000)]);
  } finally {
    await browser.close();
    await Promise.all(pending);
    store.update('instances', instance, { ended: new Date().toISOString() });
  }
  return instance;
}

function replayer(store, id) {
  const exact = new Map(), loose = new Map();
  const push = (m, k, r) => m.set(k, [...(m.get(k) ?? []), r]);
  const path = u => u.split(/[?#]/)[0];
  for (const r of store.all("SELECT * FROM requests WHERE instance=? AND status>0 AND type<>'Preflight' ORDER BY id", id)) {
    push(exact, `${r.method} ${r.url.split('#')[0]}`, r);
    push(loose, `${r.method} ${path(r.url)}`, r);
  }
  const used = new Set();
  // Same URL in order; then same path (query strings often hold nonces); then repeat the last answer.
  return (method, url) => {
    const a = exact.get(`${method} ${url.split('#')[0]}`) ?? [], b = loose.get(`${method} ${path(url)}`) ?? [];
    const r = a.find(x => !used.has(x.id)) ?? b.find(x => !used.has(x.id)) ?? a.at(-1) ?? b.at(-1);
    if (!r) return null;
    used.add(r.id);
    const responseHeaders = Object.entries(JSON.parse(r.resp_headers ?? '{}'))
      .filter(([k]) => !/^(:|content-encoding$|content-length$|transfer-encoding$)/i.test(k))
      .flatMap(([name, v]) => String(v).split('\n').map(value => ({ name, value })));
    return { responseCode: r.status, responseHeaders, body: store.get(r.resp_body).toString('base64') };
  };
}
