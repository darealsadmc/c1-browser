// The live activity map: what each site runs, takes, sends and stores, as it happens.
//
// What scripts do, and why, comes from the C++ recorder in our own build, which misses nothing in between. Another
// browser has only Chromium's own trace log, which can only be read by stopping it for a moment: its short blind spots
// are measured and shown.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { whoSet } from './cookie-answers.js';
import { launch } from './browser.js';
import { Activity, CATEGORIES } from './activity.js';
import { Ahead } from './ahead.js';
import { DebuggerPlaces } from './debugger-places.js';
import { laterOf } from './console-lines.js';
import { EngineItems } from './engine.js';
import { NO_ASKER, NOBODY_KNOWN, RealmPlaces, sitesOf } from './hidden-places.js';
import { NETWORK, networkRecorder } from './network.js';
import { codeOf } from './overview.js';
import { pageText } from './pagetext.js';
import { afterStyle } from './style-askers.js';
import { serveScreen } from './screen.js';
import { Peers } from './peers.js';
import { Wire } from './wire.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  KEEP = 20000,
  BODY = 4000;
const HTML = 'the HTML asked for it';
const SILENT = 1000; // Milliseconds without a new record after which none is on its way: the browser writes every 50
const cookieKey = (c) => `${c.domain}|${c.path}|${c.name}`;

export const live = (url, opts = {}) => (opts.store ? opts.store.whole(() => watched(url, opts)) : watched(url, opts));
async function watched(
  url,
  { headless = false, shields = true, every = 1000, args = [], store, label, person = false } = {},
) {
  const scratch = fs.mkdtempSync(path.join(store?.dir ?? os.tmpdir(), 'live-')),
    record = path.join(scratch, 'engine.c1rec');
  const browser = await launch({ headless, shields, args, record, person }).catch((e) => {
      fs.rmSync(scratch, { recursive: true, force: true });
      throw e;
    }),
    { cdp } = browser,
    activity = new Activity(),
    items = [],
    watchers = new Set();
  const pages = new Map(),
    sessions = new Map(),
    workers = new Map(),
    requests = new Map(),
    setByServer = new Map(),
    cookies = new Map(),
    problems = new Map(),
    workerPages = new Map();
  // Whose each thing is: what the recorder saw by its realms, and the rest by the frame the debugging interface names.
  const places = new DebuggerPlaces(),
    realms = new RealmPlaces(),
    { owners } = places;
  const ranIn = (thing, { home, url, sender }, page) => {
    owners.add(thing, realms.of(home), sitesOf(url), realms.of(sender?.home), owners.pages.get(page) ?? []);
    return owners.of(thing);
  };
  let next = 1,
    stopped = false,
    processes = [],
    lastCpu = new Map(),
    blind = 0,
    watched = 0,
    clock = null;
  const tell = (type, data) => {
    for (const w of watchers) w(type, data);
  };
  const problem = (what, e) => {
    const text = `${what}: ${e?.message ?? e}`;
    if (stopped) return;
    problems.set(text, (problems.get(text) ?? 0) + 1);
    tell('problems', [...problems]);
  };
  const instance = store?.insert('instances', {
      label: label ?? 'live',
      url: url ?? '',
      started: new Date().toISOString(),
      browser: browser.product,
      config: JSON.stringify({ live: true, shields, build: browser.build, pages: [] }),
    }),
    unsaved = new Set();
  const save = () => {
    if (!store) return;
    for (const i of unsaved) {
      if (!owners.of(i)) owners.add(i, [NOBODY_KNOWN]);
      owners.add(
        undefined,
        sitesOf(
          i.redirected,
          i.who?.url,
          ...[...(i.stack ?? []), ...(i.why ?? []).map((w) => w.who)].map((f) => f?.url),
        ),
      );
    }
    store.saveEvents(instance, unsaved, (i) => owners.of(i));
    unsaved.clear();
    store.update('instances', instance, {
      places: JSON.stringify([...owners.sites]),
      config: JSON.stringify({ live: true, shields, build: browser.build, pages: [...pages.values()] }),
    });
  };
  // Service and shared workers serve a site, not one page.
  const siteOf = (url) => {
    try {
      const { origin } = new URL(url);
      return origin === 'null' ? undefined : origin;
    } catch {
      return undefined;
    }
  };
  const add = (item) => {
    item.id = next++;
    if (!item.page && item.worker) item.site = siteOf(item.worker);
    items.push(item);
    unsaved.add(item);
    if (items.length > KEEP) items.shift();
    tell('item', item);
    return item;
  };
  const change = (item, more) => {
    Object.assign(item, more);
    if (item.page) delete item.site;
    unsaved.add(item);
    tell('item', item);
  };
  const page = (id, more) => {
    const p = pages.get(id) ?? { id, url: '', title: '' };
    Object.assign(p, more);
    pages.set(id, p);
    tell('page', p);
  };
  // Trace and network times share one clock.
  const wall = (monotonic) => (clock === null ? Date.now() : Math.round(monotonic + clock));

  async function attach({ sessionId: s, targetInfo: t }, from) {
    // Requests of a worker or a cross-site iframe belong to the page they are on.
    if (t.type === 'service_worker' || t.type === 'shared_worker') workers.set(s, t.url);
    if (t.type === 'iframe') inner.set(s, { frame: t.targetId, parent: from, page: inner.get(from)?.page ?? from });
    sessions.set(
      s,
      t.type === 'page' ? t.targetId : (activity.pageOf(t.parentFrameId ?? t.targetId) ?? t.parentFrameId),
    );
    if (t.type === 'worker') workerPages.set(t.url, sessions.get(s));
    if (t.type === 'page') {
      activity.frame(t.targetId, t.targetId);
      page(t.targetId, { url: t.url, title: t.title });
    }
    const send = (m, p) => cdp.send(m, p, s);
    // The order is kept, so everything is on before the target starts. Waiting for the answers first would hang a
    // service worker: it cannot answer until it runs.
    await Promise.allSettled([
      send('Network.enable', NETWORK),
      ...(t.type === 'page' || t.type === 'iframe' ? [send('Page.enable')] : []),
      send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }),
      send('Runtime.runIfWaitingForDebugger'),
    ]);
    if (t.type === 'page') {
      ready.set(t.targetId, s);
      opened.get(t.targetId)?.(s);
    }
  }
  const pending = new Set(),
    track = (what, p) => {
      const q = p
        .catch((e) => problem(what, String(e.message).replace(/^request \d+: /, '')))
        .finally(() => pending.delete(q));
      pending.add(q);
    };
  const network =
    store &&
    networkRecorder({
      store,
      instance,
      cdp,
      places,
      recorded: (id) => !!browser.recording && !elsewhere.has(id) && /^https?:/.test(requests.get(id)?.url),
      targetOf: (s) => sessions.get(s) ?? null,
      track,
      lost: (id, why) => {
        const r = requests.get(id);
        if (r) change(r, { lost: why });
      },
    });
  const opened = new Map(),
    ready = new Map();
  // Answers from the memory of a page process or from a service worker never pass the network service, where our
  // recorder sits.
  const elsewhere = new Set(),
    wire = new Wire(),
    peers = new Peers(),
    channels = new Map(),
    answers = new Map();
  function keepAnswers(finished) {
    for (const r of finished) if (r.id !== undefined && !r.socket) answers.set(r.id, r);
    for (const [id, { body, ended }] of answers) {
      const row = requests.get(id)?.request;
      if (row === undefined) continue;
      answers.delete(id);
      if (body.bytes.length) store.update('requests', row, { resp_body: store.put(body.bytes) });
      if (!body.whole)
        store.insert('gaps', {
          instance,
          what: 'response-body',
          detail: `request ${row}: ${ended ? 'part of the answer was lost' : 'still running when the session ended'}`,
        });
      if (body.packed)
        store.insert('gaps', {
          instance,
          what: 'response-body',
          detail: `request ${row}: still packed as ${body.packed}`,
        });
    }
  }
  // The text of a page is read at the end, when nothing is measured any more: on a large page it is a pause the page
  // could notice. A person ends a session by closing the window, which is too late, so there it is also read once after
  // loading.
  const inner = new Map();
  async function readText(s, moment) {
    const p = pages.get(sessions.get(s));
    if (!store || !p || p.closed || !/^https?:/.test(p.url)) return;
    const { url, title } = p,
      found = await pageText(
        cdp,
        s,
        [...inner].filter(([, f]) => f.page === s).map(([session, f]) => ({ session, ...f })),
      );
    if (pages.get(p.id)?.url !== url) return; // It went elsewhere meanwhile, so this may be the text of either.
    store.insert('texts', {
      instance,
      place: JSON.stringify(places.inPage(s, url)),
      target: p.id,
      url,
      title,
      taken: new Date().toISOString(),
      moment,
      hash: store.put(Buffer.from(JSON.stringify(found))),
    });
  }
  const batch = [];
  let flushed = () => {};
  const on = {
    'Target.detachedFromTarget': (p) => {
      inner.delete(p.sessionId);
    },
    'Page.loadEventFired': (_, s) => {
      if (person && ready.get(sessions.get(s)) === s)
        setTimeout(() => {
          if (!closing && !stopped) track('page text', readText(s, 'after it loaded'));
        }, 1500).unref();
    },
    'Target.attachedToTarget': (p, s) => attach(p, s).catch((e) => problem('could not watch a page or worker', e)),
    'Target.targetInfoChanged': ({ targetInfo: t }) => {
      if (pages.has(t.targetId)) page(t.targetId, { url: t.url, title: t.title });
    },
    'Target.targetDestroyed': ({ targetId }) => {
      if (pages.has(targetId)) page(targetId, { closed: true });
    },
    'Page.frameNavigated': ({ frame: f }, s) => {
      activity.frame(f.id, f.parentId ? (activity.pageOf(f.parentId) ?? sessions.get(s)) : f.id);
      if (!f.parentId && pages.has(f.id)) page(f.id, { url: f.url });
    },
    'Page.frameAttached': (p, s) => activity.frame(p.frameId, activity.pageOf(p.parentFrameId) ?? sessions.get(s)),
    'Network.requestWillBeSent': (p, s) => {
      clock ??= p.wallTime * 1000 - p.timestamp * 1000;
      const { request: q } = p,
        body = q.postDataEntries?.length
          ? Buffer.concat(q.postDataEntries.map((e) => Buffer.from(e.bytes ?? '', 'base64')))
          : null,
        old = requests.get(p.requestId);
      if (old && p.redirectResponse) change(old, { status: p.redirectResponse.status, redirected: q.url });
      const top = p.initiator.stack?.callFrames?.[0];
      requests.set(
        p.requestId,
        add({
          kind: 'send',
          at: Math.round(p.wallTime * 1000),
          page: activity.pageOf(p.frameId) ?? sessions.get(s),
          ...(workers.has(s) && { worker: workers.get(s) }),
          ...(network && { request: network.idOf(s, p.requestId) }),
          method: q.method,
          url: q.url,
          type: p.type,
          sent: body?.length ?? 0,
          body: body?.subarray(0, BODY).toString('utf8'),
          who: top && {
            url: top.url,
            line: top.lineNumber + 1,
            column: top.columnNumber + 1,
            fn: top.functionName || '(top level)',
          },
          why: old
            ? [{ what: 'the server redirected here', who: { url: old.url } }]
            : p.initiator.type === 'parser'
              ? [
                  {
                    what: HTML,
                    who: { url: p.initiator.url ?? p.documentURL, line: (p.initiator.lineNumber ?? 0) + 1, fn: '' },
                  },
                ]
              : [],
        }),
      );
      places.of(requests.get(p.requestId), { frame: p.frameId, session: s, urls: [q.url, p.documentURL] });
      if (!old) {
        starts.push({ id: p.requestId, key: placeKey(p.frameId, q.url), at: p.timestamp * 1000 });
        if (starts.length > 500) starts.shift();
        pair();
      }
      if (!old && askers.has(p.requestId)) asked(p.requestId, ...askers.get(p.requestId));
      const early = causes.get(p.requestId);
      if (early) explain(early);
    },
    'Network.requestServedFromCache': (p) => {
      elsewhere.add(p.requestId);
    },
    'Network.responseReceived': (p) => {
      if (p.response.fromServiceWorker) elsewhere.add(p.requestId);
      const r = requests.get(p.requestId);
      if (r) change(r, { status: p.response.status, address: p.response.remoteIPAddress });
    },
    'Network.responseReceivedExtraInfo': (p) => {
      for (const [k, v] of Object.entries(p.headers))
        if (k.toLowerCase() === 'set-cookie')
          for (const line of v.split('\n')) setByServer.set(line.split('=')[0].trim(), p.requestId);
    },
    'Network.loadingFinished': (p) => {
      const r = requests.get(p.requestId);
      if (r) change(r, { received: p.encodedDataLength });
    },
    'Network.loadingFailed': (p) => {
      const r = requests.get(p.requestId);
      if (r) change(r, { error: p.blockedReason ?? p.errorText });
    },
    'Network.webSocketCreated': (p, s) => {
      requests.set(
        p.requestId,
        add({
          kind: 'send',
          at: Date.now(),
          page: sessions.get(s),
          method: 'WebSocket',
          url: p.url,
          sent: 0,
          received: 0,
          why: [],
        }),
      );
      places.of(requests.get(p.requestId), { session: s, urls: [p.url] });
      if (askers.has(p.requestId)) asked(p.requestId, ...askers.get(p.requestId));
    },
    'Network.webSocketFrameSent': (p) => {
      const r = requests.get(p.requestId);
      if (r) change(r, { sent: r.sent + p.response.payloadData.length, body: p.response.payloadData.slice(0, BODY) });
    },
    'Network.webSocketFrameReceived': (p) => {
      const r = requests.get(p.requestId);
      if (r) change(r, { received: r.received + p.response.payloadData.length });
    },
    'Tracing.dataCollected': (p) => {
      for (const e of p.value) batch.push(e);
    },
    'Tracing.tracingComplete': (p) => {
      if (p.dataLossOccurred) problem('trace', 'the browser ran out of room and dropped activity');
      flushed();
    },
  };
  cdp.onEvent((m, p, s) => {
    try {
      places.hear(m, p, s);
      network?.on[m]?.(p, s);
      on[m]?.(p, s);
    } catch (e) {
      problem(m, e);
    }
  });

  // The trace may name a request before or after the network report does.
  const causes = new Map();
  // Our recorder sees every request start, with all callers; the network report knows only the last function. Both use
  // the same id.
  const askers = new Map();
  function asked(id, i) {
    const r = requests.get(id);
    if (!r) {
      askers.set(id, [i]);
      return;
    }
    const { stack } = i,
      pid = i.mark[0];
    askers.delete(id);
    ranIn(r, i, r.page);
    change(
      r,
      stack.length
        ? {
            pid,
            who: named(stack[0]),
            stack: stack.map(named),
            exact: true,
            ...(!r.redirected && { why: engine.why(i) }),
          }
        : { pid },
    );
    const late = !r.redirected && afterStyle(r.type, stack.map(named), store?.script(stack[0]?.script), i.style);
    if (late)
      change(r, {
        ...late,
        stack: late.stack.length ? late.stack : undefined,
        exact: late.stack.length ? true : undefined,
        why: [...late.why, ...engine.why(i)],
      });
    else if (stack.length && !r.redirected) doubt(r, i);
  }
  // The sender of a message can be a process whose records arrive a moment later. Such a chain is looked at once more.
  const doubts = [],
    doubt = (item, i) => {
      if (item.why.some((w) => /^who sent/.test(w.gap ?? ''))) doubts.push([item, i]);
    };
  // New documents and worker scripts are asked for by the browser process under an id the page process does not know.
  // They are joined by frame and address, and by time when the same address is opened again.
  const placeKey = (frame, url) => `${frame ?? ''}|${url.split('#')[0]}`,
    starts = [],
    unpaired = [];
  function sentTo(i, at) {
    unpaired.push({ key: placeKey(i.target, i.address), i, at });
    if (unpaired.length > 500) unpaired.shift();
    pair();
  }
  function pair() {
    for (const u of [...unpaired]) {
      const s = starts
        .filter((s) => s.key === u.key && s.at > u.at - 50 && s.at < u.at + 5000)
        .sort((a, b) => a.at - b.at)[0];
      if (!s) continue;
      unpaired.splice(unpaired.indexOf(u), 1);
      starts.splice(starts.indexOf(s), 1);
      asked(s.id, u.i);
    }
  }
  const named = (f) => ({ ...f, fn: f.fn || (f.range ? '(no name)' : '(top level)') });
  function explain(c) {
    const r = requests.get(c.request);
    if (!r) {
      causes.set(c.request, c);
      return;
    }
    causes.delete(c.request);
    change(r, {
      ...(!r.exact && { who: c.who ?? r.who, stack: c.stack }),
      why: c.why.length ? c.why : r.why,
      worker: c.worker ?? r.worker,
      pid: c.pid,
      page: r.page ?? c.page,
    });
  }

  const ahead = new Ahead((r) => realms.ahead(r.fields, r.time));
  let grew = performance.now(); // When the file had something new last. It is read to its end each time
  const engine = browser.recording
      ? new EngineItems(
          store &&
            ((s) =>
              store.insert('scripts', {
                instance,
                place: JSON.stringify(ranIn({}, s, s.frame ? activity.pageOf(s.frame) : workerPages.get(s.worker))),
                target: (s.frame ? activity.pageOf(s.frame) : workerPages.get(s.worker)) ?? null,
                url: s.url,
                kind: s.kind,
                hash: store.put(Buffer.isBuffer(s.source) ? s.source : Buffer.from(s.source)),
                stack: s.stack.length ? JSON.stringify(s.stack) : null,
                line: s.line,
                col: s.column,
                world: s.world,
                failed: s.failed ? 1 : null,
              })),
          ahead,
          (id) => store?.script(id),
          (s) => {
            ranIn(undefined, s);
            return false;
          },
        )
      : null,
    unexplained = new Map();
  const lines = new Map(); // Of the console, by their records
  let readTo = 0;
  if (engine)
    engine.seen = (r) => {
      const { kind, process, fields: f } = r;
      if (kind === 'RealmBegin') realms.add(process, f, r.time);
      if (store) finished.push(...wire.feed([r]));
      if (kind === 'RealmBegin' && f.frame && !activity.pageOf(f.frame))
        activity.frame(f.frame, f.top ?? f.frame, process);
    };
  const finished = [];
  function readRecorder() {
    const fd = fs.openSync(record),
      size = fs.fstatSync(fd).size,
      piece = Buffer.alloc(size - readTo);
    try {
      fs.readSync(fd, piece, 0, piece.length, readTo);
    } finally {
      fs.closeSync(fd);
    }
    readTo = size;
    const again = doubts.splice(0);
    ahead.add(piece);
    if (piece.length) grew = performance.now();
    for (const i of [
      ...[...ahead.take(stopped || performance.now() - grew > SILENT)].flatMap((records) => engine.feed(records)),
      ...(stopped ? engine.rest() : []),
    ]) {
      if (i.kind === 'later' && i.line) {
        const line = lines.get(String(i.of));
        if (line) change(line, laterOf(i.line, line.at));
      }
      if (i.kind === 'count' || i.kind === 'later') continue;
      const { frame, time } = i;
      if (i.kind === 'request') {
        if (i.request !== undefined) asked(i.request, i);
        else sentTo(i, time);
        continue;
      }
      if (i.kind === 'peer') {
        talked(i);
        continue;
      }
      if (i.kind === 'pause') continue; // Only the C1 page can stop a page, and shows it itself.
      if (i.by === 'server') {
        delete i.time;
        delete i.stack;
        delete i.deeper;
        const r = requests.get(i.request);
        const { mark, answer, unsure, ...rest } = i;
        const set = add({
          at: clock === null ? Date.now() : wall(time),
          ...rest,
          by: unsure === 'writer' ? 'unknown' : 'server',
          page: r?.page,
          worker: r?.worker,
          request: r?.request,
          why: r ? [] : [{ gap: whoSet(unsure) }],
        });
        owners.add(set, sitesOf(i.url), r ? (owners.of(r) ?? []) : [NO_ASKER]);
        continue;
      }
      const item = add({
        at: clock === null ? Date.now() : wall(time),
        page: frame ? activity.pageOf(frame) : workerPages.get(i.worker),
        pid: i.mark[0],
        ...engine.told(i),
      });
      if (i.kind === 'console') lines.set(String(i.mark), item);
      ranIn(item, i, item.page);
      doubt(item, i);
    }
    if (store) keepAnswers([...finished.splice(0), ...(stopped ? wire.rest() : [])]);
    for (const [item, i] of again) change(item, { why: item.kind === 'send' ? engine.why(i) : engine.told(i).why });
  }
  // WebRTC is only in our own recording; the debugging interface has no word for it.
  function talked(i) {
    const { item, messages, key, isNew } = peers.add(i),
      stack = i.stack.map(named),
      m = messages.at(-1);
    if (isNew)
      channels.set(
        key,
        add({
          at: clock === null ? Date.now() : wall(i.time),
          page: i.frame ? activity.pageOf(i.frame) : workerPages.get(i.worker),
          pid: i.mark[0],
          ...item,
          stack,
          ...(stack.length && { who: stack[0], exact: true }),
          why: engine.why(i),
        }),
      );
    else change(channels.get(key), item);
    const place = ranIn(channels.get(key), i, channels.get(key).page);
    store?.putFrames([
      {
        instance,
        place: JSON.stringify(place),
        url: item.url,
        direction: m.sent ? 'sent' : 'received',
        opcode: m.opcode,
        bytes: m.bytes,
      },
    ]);
  }
  // A record can be read up to SILENT after it was written, so a change that nobody has explained waits longer.
  function showUnexplained(until = Infinity) {
    for (const [k, i] of unexplained) {
      const isKnown = engine.cookies.has(i.name);
      if (!isKnown && i.at > until) continue;
      unexplained.delete(k);
      if (!isKnown) add(i);
    }
  }
  async function readCookies() {
    if (engine) {
      readRecorder();
      showUnexplained(Date.now() - 2 * SILENT);
    }
    for (const c of (await cdp.send('Storage.getCookies')).cookies) {
      const k = cookieKey(c);
      if (cookies.get(k) === c.value) continue;
      const known = cookies.has(k),
        from = setByServer.get(c.name),
        server = from && (requests.get(from)?.url ?? 'a server'),
        seen = engine?.cookies.has(c.name);
      cookies.set(k, c.value);
      setByServer.delete(c.name);
      // Values stay out of the screen. Which script wrote it needs our own cookie hook.
      if (seen) continue; // Already listed, with the script or the request that set it.
      const item = {
        kind: 'store',
        at: Date.now(),
        name: c.name,
        domain: c.domain,
        size: c.value.length,
        changed: known,
        httpOnly: c.httpOnly,
        by: server ? 'server' : 'script',
        url: server,
        why: server
          ? []
          : [
              {
                gap:
                  'no server set it, so a script did; ' +
                  (engine ? 'the recorder did not see it' : 'naming the script needs our own browser build'),
              },
            ],
      };
      owners.add(item, sitesOf(server, `https://${c.domain.replace(/^\./, '')}`));
      if (!engine) add(item);
      else unexplained.set(k, item);
    }
  }
  async function readProcesses(seconds) {
    const { processInfo } = await cdp.send('SystemInfo.getProcessInfo');
    processes = processInfo.map((p) => ({
      pid: p.id,
      type: p.type.split('.')[0],
      cpu: Math.max(0, Math.round(((p.cpuTime - (lastCpu.get(p.id) ?? p.cpuTime)) / seconds) * 100)),
      pages: [
        ...new Set(
          items
            .slice(-2000)
            .filter((i) => i.pid === p.id && i.page)
            .map((i) => i.page),
        ),
      ],
    }));
    lastCpu = new Map(processInfo.map((p) => [p.id, p.cpuTime]));
    tell('processes', processes);
  }
  const start = () =>
    cdp.send('Tracing.start', {
      transferMode: 'ReportEvents',
      traceConfig: { recordMode: 'recordAsMuchAsPossible', includedCategories: CATEGORIES, excludedCategories: ['*'] },
    });
  let closing = false,
    hurry = () => {},
    unread = 0;
  // With our own recorder there is nothing to stop: its file is read while it grows.
  async function follow() {
    while (!stopped) {
      if (!closing)
        await Promise.race([
          sleep(every),
          new Promise((r) => {
            hurry = r;
          }),
          cdp.closed,
        ]);
      const last = closing;
      if (stopped) break;
      try {
        await Promise.all([readCookies(), readProcesses(every / 1000)]);
        save();
        if (!store) unsaved.clear();
      } catch (e) {
        if (stopped || last) break;
        problem('live reading', e);
        await sleep(500);
      }
      if (last) break;
    }
  }
  async function loop() {
    // Stopping to read takes longer on a busy computer. Watching at least four times as long as that keeps the blind
    // share small.
    let began = performance.now(),
      took = 0;
    while (!stopped) {
      if (!closing)
        await Promise.race([
          sleep(Math.max(every, Math.min(10000, took * 4))),
          new Promise((r) => {
            hurry = r;
          }),
          cdp.closed,
        ]);
      const last = closing;
      unread = (performance.now() - began) / 1000;
      if (stopped) break;
      const ended = performance.now(),
        done = new Promise((r) => {
          flushed = r;
        });
      try {
        await cdp.send('Tracing.end');
        await Promise.race([done, cdp.closed]);
        if (stopped) break;
        const events = batch.splice(0);
        if (!last) await start();
        const again = performance.now();
        took = again - ended;
        watched += ended - began;
        if (!last) blind += took;
        began = again;
        unread = 0;
        for (const i of activity.read(events)) {
          i.at = wall(i.at);
          if (i.kind === 'cause') explain(i);
          else places.of(add(i), { page: i.page, urls: [i.worker, i.who?.url] });
        }
        await Promise.all([readCookies(), readProcesses((again - ended + every) / 1000)]);
        tell('blind', blind / (blind + watched));
        if (store) save();
        else unsaved.clear();
        if (last) break;
      } catch (e) {
        if (stopped || last) break;
        problem('live reading', e);
        await sleep(500);
        await start().catch(() => {});
      }
    }
  }
  try {
    if (!engine) await start();
    await cdp.send('Target.setDiscoverTargets', { discover: true });
    await cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
    if (url) {
      // An address given to createTarget is asked for before anybody listens, so the page is opened empty and sent
      // there.
      const { targetInfos: before } = await cdp.send('Target.getTargets');
      const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
      for (const t of before)
        if (t.type === 'page') cdp.send('Target.closeTarget', { targetId: t.targetId }).catch(() => {}); // The empty start page
      const s = await Promise.race([
        new Promise((r) => {
          if (ready.has(targetId)) r(ready.get(targetId));
          else opened.set(targetId, r);
        }),
        sleep(10000).then(() => {
          throw new Error('the page did not open');
        }),
      ]);
      cdp.send('Page.navigate', { url }, s).then(
        (r) => {
          if (r.errorText) problem('the page did not load', r.errorText);
        },
        (e) => problem('the page did not load', e),
      );
    }
  } catch (e) {
    stopped = true;
    await browser.close();
    throw e;
  }
  const looping = engine ? follow() : loop();

  const screen = await serveScreen(
    () => ({
      product: browser.product,
      pages: [...pages.values()],
      items,
      processes,
      problems: [...problems],
      blind: blind / (blind + watched || 1),
    }),
    watchers,
    store &&
      ((id, n) =>
        codeOf(
          store,
          instance,
          items.find((i) => i.id === id),
          n,
        )),
  );
  let ending;
  const close = () => (ending ??= finish());
  const finish = async () => {
    // Read what the browser has seen since the last look, unless its window is already gone.
    closing = true;
    await Promise.race([
      Promise.all(
        [...ready.values()].map((s) =>
          readText(s, 'at the end').catch((e) => {
            if (!pages.get(sessions.get(s))?.closed) problem('page text', e);
          }),
        ),
      ),
      cdp.closed,
      sleep(5000),
    ]);
    hurry();
    await Promise.race([looping, cdp.closed, sleep(15000)]);
    await Promise.race([Promise.all(pending), cdp.closed, sleep(5000)]);
    stopped = true;
    screen.close();
    await browser.close();
    await looping;
    if (unread > 0.5)
      problems.set(
        `the browser closed before the last ${unread.toFixed(1)} seconds were read; what ran and what was taken then is missing`,
        1,
      );
    if (engine) {
      readRecorder();
      showUnexplained();
      for (const p of engine.problems) problems.set(`recorder: ${p}`, 1);
    }
    if (!store) {
      fs.rmSync(scratch, { recursive: true, force: true });
      return;
    }
    // The recording holds the exact values, so it is kept with the session.
    if (engine) {
      fs.mkdirSync(path.join(store.dir, 'recordings'), { recursive: true });
      fs.renameSync(record, path.join(store.dir, 'recordings', `${instance}.c1rec`));
    }
    fs.rmSync(scratch, { recursive: true, force: true });
    save();
    if (blind)
      store.insert('gaps', {
        instance,
        what: 'blind time',
        detail: `${((blind / (blind + watched)) * 100).toFixed(1)}% of the time was not watched, in short breaks`,
      });
    for (const [what, n] of problems)
      store.insert('gaps', { instance, what: 'problem', detail: n > 1 ? `${what} (${n} times)` : what });
    store.update('instances', instance, { ended: new Date().toISOString() });
  };
  cdp.closed.then(close);
  return {
    instance,
    recorder: !!engine,
    address: screen.address,
    items,
    pages,
    closed: cdp.closed,
    close,
    get blind() {
      return blind / (blind + watched || 1);
    },
    problems,
  };
}
