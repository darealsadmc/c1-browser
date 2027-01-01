import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { AnswerOrder } from './answer-order.js';
import { cutNote } from './browser-end.js';
import { launch, launchQuiet } from './browser.js';
import { buildOf } from './build.js';
import { packCoverage, START } from './coverage.js';
import { DebuggerPlaces } from './debugger-places.js';
import { importRecording } from './import.js';
import { NETWORK, networkRecorder } from './network.js';
import { PageMessages } from './page-messages.js';
import { isCritical, isRestart, isShort } from './request-heads.js';
import { pageText } from './pagetext.js';
import { RecordedWork } from './recorded-work.js';
import { removeFolder } from './run-script.js';
import { Wire } from './wire.js';
import { hadShields, judge, keepTape, leftNote, readRun, replaySwitches, tapeOf, tell } from './replay.js';
import { StoredValues } from './secret-sources.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;

// Ends when the thread has time for it: this command never interrupts a script (ShouldInterruptForMethod in Blink),
// runs nothing, and fails, since there is no such object.
const isFree = (cdp, sid) => cdp.send('Runtime.getProperties', { objectId: 'none' }, sid).catch(() => {});

// Records one page load as an instance. With `replay`, every request is answered from that instance instead of the
// network, and in our own browser every answer an API gave as well (replay.js). How well that went is in the settings
// of the new instance, under `replay`. `flags` are for V8, in a replay. `recorded(file, { killed })` may read what the
// engine wrote; then a page is not done while more of it comes than idle turns. `readAfter(file)` is the same without
// that, so the page takes no longer than otherwise. `soonest`: a page that did nothing for so long is done already when
// every thread of it is free. After `idle` only its own thread has to be, and that no longer than LONGEST_BUSY.
// `steer(run)` takes the browser over: the page is only recorded until its promise ends, and nothing is worked out from
// that afterwards.
// `enough(instance)`: whether the caller has all it wants, asked every 50 ms. Then nothing is waited for any longer.
export const capture = (store, url, opts) => store.whole(() => captured(store, url, opts));
async function captured(store, url, opts = {}) {
  const {
    label = '',
    idle = 1500,
    timeout = 30000,
    manual = false,
    headless = false,
    args = [],
    replay,
    shields = !!replay && hadShields(store, replay),
    functions = false,
    files,
    steer,
    recorded,
    readAfter,
    flags,
    soonest = idle,
    enough = () => false,
  } = opts;
  const dir = fs.mkdtempSync(path.join(store.dir, 'engine-')),
    record = path.join(dir, 'engine.c1rec');
  try {
    return await captureIn(record, store, url, {
      label,
      idle,
      timeout,
      manual,
      headless,
      args,
      shields,
      replay,
      functions,
      files,
      steer,
      recorded,
      readAfter,
      flags,
      soonest,
      enough,
    });
  } finally {
    await removeFolder(dir);
  }
}
// A replay is at work while its order waits up to a second for each thing that never comes, and only the recording
// grows then. That counts for as long as the visit took and this much more, because a page with endless timers never
// rests.
const LONGER_THAN_THE_VISIT = 5000;
// A page that lays out a long document does nothing that is heard of for seconds. One that never gets free is not
// waited for any longer than this. A worker is not waited for: it may stand in Atomics.wait() for good.
const LONGEST_BUSY = 10_000;
// What sends requests of its own. A dedicated worker asks through its page. The browser itself asks for the script of a
// service worker, and that request belongs to the worker.
const ASKS = new Set(['page', 'iframe', 'service_worker', 'shared_worker']);
const ATTACH = { autoAttach: true, waitForDebuggerOnStart: true, flatten: true };
const lengthOf = ({ started, ended }) => (ended ? Date.parse(ended) - Date.parse(started) : 0);

async function captureIn(
  record,
  store,
  url,
  {
    label,
    idle,
    timeout,
    manual,
    headless,
    args,
    shields,
    replay,
    functions,
    files,
    steer,
    recorded,
    readAfter,
    flags,
    soonest,
    enough,
  },
) {
  const source = replay && tapeOf(store, replay),
    tape = source?.tape && path.join(path.dirname(record), 'tape.c1rec');
  if (tape) fs.writeFileSync(tape, store.get(source.tape));
  const browser = await launch({
    headless,
    shields,
    record,
    files,
    args: [...(replay ? replaySwitches(tape, source?.exact, flags) : []), ...args],
  });
  const { cdp } = browser;
  const instance = store.insert('instances', {
    label,
    url,
    started: new Date().toISOString(),
    browser: browser.product,
    config: J({ args: withoutLogins(args), shields, replayOf: replay?.id, build: browser.build }),
  });
  const gap = (what, detail) => store.insert('gaps', { instance, what, detail: String(detail) });
  const hashes = new Map(); // Of the text of each script, by session and number
  const targets = new Map(),
    inflight = new Set(),
    pending = new Set();
  let lastActivity = Date.now(),
    loaded = false,
    killed = false;
  const track = (what, p) => {
    const q = p.catch((e) => gap(what, e.message)).finally(() => pending.delete(q));
    pending.add(q);
  };

  const isPage = (type) => type === 'page' || type === 'iframe';
  const areFree = (types) =>
    Promise.all([...targets].filter(([, type]) => types(type)).map(([sid]) => isFree(cdp, sid)));
  const again = replay && replayer(store, replay.id);
  const order = again && new AnswerOrder(again.ofPage(url), () => Promise.race([areFree(isPage), sleep(LONGEST_BUSY)]));
  for (const u of again?.short ?? [])
    gap(
      'replay-headers',
      `${u}: the capture kept only the headers of a 304 for an answer of the cache, so its content-type is missing. The page can come out differently`,
    );
  const places = new DebuggerPlaces();
  const dropped = new Map(); // Network id -> { row, why } of answers that Chromium let go when the page went on
  const network = networkRecorder({
    store,
    instance,
    cdp,
    places,
    targetOf: (s) => targets.get(s),
    track,
    inflight,
    known: (id) => again?.bodyOf(id),
    lost: (id, why, row) => !!dropped.set(id, { row, why }),
  });

  const inner = [];
  async function setup(sid, type, frame, parent) {
    if (type === 'iframe') inner.push({ session: sid, frame, parent });
    targets.set(sid, type);
    // Each command is independent: worker targets do not implement every domain. Resume always goes last.
    const need = (m, p) => cdp.send(m, p, sid).catch((e) => gap(`setup:${type}`, e.message));
    const jobs = [
      need('Network.enable', NETWORK),
      need('Debugger.enable', { maxScriptsCacheSize: 5e8 }),
      need('Debugger.setSkipAllPauses', { skip: true }),
      ...(functions ? START.map(([m, p]) => need(m, p)) : []),
      need('Target.setAutoAttach', ATTACH),
    ];
    if (type === 'page' || type === 'iframe') jobs.push(need('Page.enable'));
    if (replay && ASKS.has(type)) jobs.push(need('Fetch.enable', { patterns: [{ urlPattern: '*' }] }));
    jobs.push(cdp.send('Runtime.runIfWaitingForDebugger', {}, sid).catch(() => {}));
    await Promise.all(jobs);
  }

  async function answer(p, sid) {
    const hit = again.serve(p);
    if (!hit) {
      gap('replay-miss', `${p.request.method} ${p.request.url}`);
      return cdp.send('Fetch.failRequest', { requestId: p.requestId, errorReason: 'InternetDisconnected' }, sid);
    }
    const { id, isEmpty, ...given } = hit;
    if (!(await order.turn(id, p.networkId))) return undefined;
    if (isEmpty) gap('replay-body', `${p.request.url}: the recording has no content of it, so nothing in it runs`);
    return cdp.send('Fetch.fulfillRequest', { requestId: p.requestId, ...given }, sid);
  }

  const on = {
    'Target.attachedToTarget': (p, s) =>
      track('attach', setup(p.sessionId, p.targetInfo.type, p.targetInfo.targetId, s)),
    'Page.loadEventFired': () => {
      loaded = true;
    },
    'Fetch.requestPaused': (p, s) => track('replay', answer(p, s)),
    'Debugger.scriptParsed': (p, s) => track('script', saveScript(p, s)),
    ...network.on,
  };
  async function saveScript(p, s) {
    const place = J(places.of({}, { frame: p.executionContextAuxData?.frameId, session: s, urls: [p.url] }));
    places.names({ initiator: { stack: p.stackTrace } });
    const wasm = p.scriptLanguage === 'WebAssembly',
      known = !wasm && again?.scriptOf(p.hash);
    const x = known ? {} : await cdp.send('Debugger.getScriptSource', { scriptId: p.scriptId }, s);
    // No URL plus a creation stack means the engine compiled it from a string: eval, Function, or a string timer.
    const kind = wasm
      ? 'wasm'
      : p.url.startsWith('blob:')
        ? 'blob'
        : p.url.startsWith('data:')
          ? 'data'
          : p.url
            ? 'url'
            : p.stackTrace
              ? 'eval'
              : 'anonymous';
    const hash = known || store.put(wasm ? Buffer.from(x.bytecode, 'base64') : Buffer.from(x.scriptSource));
    if (!wasm) hashes.set(`${s}:${p.scriptId}`, hash);
    store.insert('scripts', {
      instance,
      place,
      target: targets.get(s),
      url: p.url,
      kind,
      hash,
      stack: p.stackTrace && J(p.stackTrace),
    });
  }
  cdp.onEvent((m, p, s) => {
    places.hear(m, p, s);
    if (m === 'Network.loadingFinished' || m === 'Network.loadingFailed') order?.arrived(p.requestId);
    if (!on[m]) return;
    lastActivity = Date.now();
    try {
      on[m](p, s);
    } catch (e) {
      gap(m, e.message);
    }
  });

  try {
    // Several pages can share this worker, so none of them tells of it.
    await cdp.send('Target.setAutoAttach', { ...ATTACH, filter: [{ type: 'shared_worker' }] });
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    await setup(sessionId, 'page');
    // From the first moment, because the page can stand still before it has loaded.
    const steered = steer?.({ cdp, record, profile: browser.profile, closed: cdp.closed });
    const nav = await cdp.send('Page.navigate', { url }, sessionId);
    if (nav.errorText) gap('navigate', nav.errorText);
    if (steer) {
      await Promise.race([steered, cdp.closed]);
      return instance;
    }
    if (manual) await cdp.closed;
    else {
      const end = Date.now() + timeout;
      const growsUntil = replay ? Date.now() + lengthOf(replay) + LONGER_THAN_THE_VISIT : 0;
      let written = 0;
      const grows = () => {
        const { size = 0 } = fs.statSync(record, { throwIfNoEntry: false }) ?? {}; // None without our own engine
        const isMore = size !== written;
        written = size;
        return isMore;
      };
      const work = recorded && new RecordedWork(record);
      let asked = 0;
      let free = 0; // The last activity after which every thread answered
      let pagesFree = 0; // And the one after which those of pages and frames did
      const askThreads = async () => {
        const at = lastActivity;
        asked = at;
        await areFree(isPage);
        pagesFree = at;
        await areFree((type) => !isPage(type));
        free = at;
      };
      const isQuiet = () => {
        const quiet = Date.now() - lastActivity;
        if (quiet > soonest && asked !== lastActivity) askThreads();
        if (quiet > soonest && free === lastActivity) return true;
        return quiet > idle && (pagesFree === lastActivity || quiet > idle + LONGEST_BUSY);
      };
      // Without the page there is only the browser's own page that says so. It never rests: it has a game in it, and
      // asks again and again.
      const isGone = nav.errorText && nav.errorText !== 'net::ERR_ABORTED';
      while (
        !isGone &&
        Date.now() < end &&
        !enough(instance) &&
        !((loaded || nav.errorText) && !inflight.size && !pending.size && isQuiet())
      ) {
        await sleep(50);
        // Both are asked each time, because each counts from the last time.
        const [isMore, isWork] = [grows(), !!work?.hasMore()];
        if (isWork || (isMore && Date.now() < growsUntil)) lastActivity = Date.now();
      }
      if (!isGone && pagesFree !== lastActivity && Date.now() < end && !enough(instance))
        gap('busy', 'the page was still busy when the capture ended, so what it did after that is missing');
      if (Date.now() >= end) gap('timeout', `page still active after ${timeout}ms (${inflight.size} requests open)`);
      const { cookies } = await cdp.send('Storage.getCookies');
      store.update('instances', instance, { cookies: J(cookies) });
      // Last, because reading the text makes the page work out its layout.
      const found = nav.errorText
        ? null
        : await Promise.race([pageText(cdp, sessionId, inner), sleep(5000)]).catch((e) => gap('page text', e.message));
      if (found)
        store.insert('texts', {
          instance,
          place: J(places.inPage(sessionId, found.frames[0].url)),
          target: 'page',
          url: found.frames[0].url,
          title: found.frames[0].title,
          taken: new Date().toISOString(),
          moment: 'at the end',
          hash: store.put(Buffer.from(J(found))),
        });
    }
    await Promise.race([Promise.all(pending), sleep(5000)]);
    if (functions) await Promise.race([keepFunctions(), sleep(10000)]);
  } finally {
    order?.end();
    killed = !(await browser.close());
    await Promise.all(pending);
    store.update('instances', instance, { ended: new Date().toISOString(), places: J([...places.owners.sites]) });
  }
  if (order?.missed)
    gap(
      'replay-order',
      `answers that were not asked for when it was their turn, so others came before them: ${order.missed}`,
    );
  if (browser.recording) fillDropped();
  for (const { row, why } of dropped.values()) gap('response-body', `request ${row}: ${why}`);
  if (killed && !browser.recording) gap('browser', 'it did not close and was ended by force');
  if (browser.recording) {
    recorded?.(record, { killed });
    readAfter?.(record);
    keepEngine();
  }
  return instance;

  // Our own recorder sits where the bytes come in, so it still has them.
  function fillDropped() {
    if (!dropped.size) return;
    const wire = new Wire();
    const keep = (finished) => {
      for (const { id, body } of finished) {
        if (!dropped.has(id) || !body.whole || body.packed) continue;
        store.update('requests', dropped.get(id).row, { resp_body: store.put(body.bytes) });
        dropped.delete(id);
      }
    };
    try {
      readRun(record, (r) => keep(wire.feed([r])));
    } catch (e) {
      gap('recording', e.message);
    }
  }

  // How often each function ran. A worker that has ended takes its count with it.
  async function keepFunctions() {
    const all = await Promise.all(
      [...targets].map(async ([sid, type]) => {
        try {
          return packCoverage((await cdp.send('Profiler.takePreciseCoverage', {}, sid)).result, (id) =>
            hashes.get(`${sid}:${id}`),
          );
        } catch (e) {
          gap('functions', `not counted in a ${type}: ${e.message}`);
          return [];
        }
      }),
    );
    store.update('instances', instance, {
      config: J({ ...JSON.parse(store.instance(instance).config), functions: store.put(Buffer.from(J(all.flat()))) }),
    });
  }

  // What only the C++ recorder knows: the answers for a later replay, and how this one went.
  function keepEngine() {
    try {
      const config = JSON.parse(store.instance(instance).config);
      const messages = new PageMessages();
      const stored = new StoredValues();
      const {
        realms,
        threads,
        problems,
        places: whose,
        scripts,
        sockets,
        unkept,
      } = readRun(record, (r) => {
        messages.add(r);
        stored.add(r);
      });
      messages.keep(store, instance, whose);
      if (killed) gap('recording', cutNote(problems));
      const report = replay && judge(store, source, record, { shields });
      if (report) report.builds = { recorded: buildOf(replay), replayed: buildOf(store.instance(instance)) };
      store.update('instances', instance, {
        config: J({
          ...config,
          ...keepTape(store, realms, threads(), { places: whose, scripts, sockets, unkept }),
          ...stored.keep(store),
          ...(report && { replay: report }),
        }),
      });
      if (report?.able && leftNote(report)) gap('replay-differs', tell(report).join(' '));
    } catch (e) {
      gap('recording', killed ? `${e.message}; the browser was ended by force` : e.message);
    }
  }
}

/** Switches of a browser as they are saved: an address keeps no name and no password. */
export const withoutLogins = (args) => args.map((arg) => arg.replace(/(:\/\/|[=;,]\s*)[^/@\s;,=]+@/g, '$1'));

// The same without the debugging interface. The page is taken to be done when the recorder has had nothing new to write
// for a while.
export async function captureQuiet(
  store,
  url,
  { label = '', idle = 2500, timeout = 30000, args = [], shields = false } = {},
) {
  const dir = fs.mkdtempSync(path.join(store.dir, 'quiet-')),
    record = path.join(dir, 'engine.c1rec'),
    size = () => {
      try {
        return fs.statSync(record).size;
      } catch {
        return 0;
      }
    };
  try {
    const browser = launchQuiet(url, { record, args, shields }),
      end = Date.now() + timeout;
    let last = 0,
      since = Date.now(),
      gone = false;
    browser.closed.then(
      () => {
        gone = true;
      },
      () => {
        gone = true;
      },
    );
    while (!gone && Date.now() < end && !(last > 0 && Date.now() - since > idle)) {
      await sleep(100);
      const now = size();
      if (now !== last) {
        last = now;
        since = Date.now();
      }
    }
    const build = browser.build();
    const late = Date.now() >= end,
      polite = await browser.close();
    if (!size()) throw new Error('This browser has no recorder. Set C1_BROWSER to the C1 build.');
    const cut = polite ? null : cutNote(readRun(record).problems);
    const id = importRecording(store, record, {
      label,
      url,
      config: { quiet: true, shields, args: withoutLogins(args), build },
    });
    if (late) store.insert('gaps', { instance: id, what: 'timeout', detail: `page still active after ${timeout}ms` });
    if (!polite) store.insert('gaps', { instance: id, what: 'recording', detail: cut });
    return id;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export function replayer(store, id) {
  const exact = new Map(),
    loose = new Map(),
    short = new Set();
  const push = (m, k, r) => m.set(k, [...(m.get(k) ?? []), r]);
  const path = (u) => u.split(/[?#]/)[0];
  const rows = store
    .all("SELECT * FROM requests WHERE instance=? AND status>0 AND type<>'Preflight' ORDER BY id", id)
    .filter((r) => !isRestart(r) && r.moments !== 'null');
  for (const r of rows) {
    if (isShort(r, exact.get(`${r.method} ${r.url.split('#')[0]}`) ?? [])) short.add(r.url);
    push(exact, `${r.method} ${r.url.split('#')[0]}`, r);
    push(loose, `${r.method} ${path(r.url)}`, r);
  }
  // What the page is given again is not read back from the browser: tens of megabytes would go through the connection
  // that also has to tell of every held request, and the page would wait for its answers that long.
  const bodies = new Map(),
    scripts = new Map();
  for (const { hash } of store.all(
    "SELECT DISTINCT hash FROM scripts WHERE instance=? AND kind<>'wasm' AND hash IS NOT NULL",
    id,
  ))
    for (const name of digests(store.get(hash))) scripts.set(name, hash);
  const used = new Set();
  // Same URL in order; then same path (query strings often hold nonces); then repeat the last answer.
  const serve = ({ request: { method, url }, networkId, resourceType }) => {
    const a = exact.get(`${method} ${url.split('#')[0]}`) ?? [],
      b = loose.get(`${method} ${path(url)}`) ?? [];
    const r = a.find((x) => !used.has(x.id)) ?? b.find((x) => !used.has(x.id)) ?? a.at(-1) ?? b.at(-1);
    if (!r) return null;
    used.add(r.id);
    if (networkId && r.resp_body) bodies.set(networkId, r.resp_body);
    const responseHeaders = Object.entries(JSON.parse(r.resp_headers ?? '{}'))
      .filter(([k]) => !/^(:|content-encoding$|content-length$|transfer-encoding$)/i.test(k))
      // The browser would ask for the page once more and be given the answer to its next visit. No page can read these.
      .filter(([k]) => resourceType !== 'Document' || !isCritical(k))
      .flatMap(([name, v]) =>
        String(v)
          .split('\n')
          .map((value) => ({ name, value })),
      );
    // An imported recording has no body for an answer that was empty, which a page or script seldom is.
    const isEmpty = !r.resp_body && r.status === 200 && ['Document', 'Script'].includes(resourceType);
    return {
      id: r.id,
      responseCode: r.status,
      responseHeaders,
      body: store.get(r.resp_body).toString('base64'),
      isEmpty,
    };
  };
  // The recording of a person holds other pages too, by their number. A capture has one, and names what asked.
  const ofPage = (url) => {
    const { recorded } = JSON.parse(store.instance(id).config);
    const first = rows.find((r) => r.type === 'Document' && r.url.split('#')[0] === url.split('#')[0]);
    if (!recorded || !first?.target) return rows;
    const askedAt = (r) => JSON.parse(r.moments ?? 'null')?.[0];
    // Nobody knows who asked for some of them. Before there was a page it was the browser, such as for its own lists,
    // and a replay never asks for that.
    const mayBeIts = (r) => r.target === null && !(askedAt(r) < askedAt(first));
    return rows.filter((r) => r.target === first.target || mayBeIts(r));
  };
  return { ofPage, serve, short, bodyOf: (networkId) => bodies.get(networkId), scriptOf: (hash) => scripts.get(hash) };
}
// How V8 names the text of a script: SHA-256 of its UTF-8 or of its UTF-16, depending on the version. A script with
// another name is read.
const digests = (text) =>
  [text, Buffer.from(text.toString('utf8'), 'utf16le')].map((b) => createHash('sha256').update(b).digest('hex'));
