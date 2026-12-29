// Opens a page once in a fresh browser and notes what a person would call broken: errors, failed requests, processes
// that died, what the page shows and how long it took. It looks and never touches the page.
import { launch } from './browser.js';
import { DebuggerPlaces } from './debugger-places.js';
import { pageText } from './pagetext.js';
import { addressesIn } from './sites.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const QUIET = 1500; // Milliseconds without a request, after which a page counts as finished
const PATIENCE = 5000; // For a page that should answer at once
const NAMES = {
  page: 'the page',
  iframe: 'a frame',
  worker: 'a worker',
  shared_worker: 'a worker',
  service_worker: 'a worker',
};

const wordsOf = (args) => args.map((a) => a.value ?? a.unserializableValue ?? a.description ?? a.type).join(' ');

// What one visit saw, filled in by the events of the debugging interface. Each thing has the place it is of.
export class Notes {
  places = new DebuggerPlaces();
  errors = []; // { text, url, place }
  failed = []; // { url, method, why, place }
  died = []; // { who, place }
  requests = new Map(); // { url, method, place }
  busy = new Set();
  lastNews = Date.now();
  loaded = false;
  began;

  on = {
    'Runtime.executionContextCreated': ({ context: { id, auxData } }, session) => {
      this.#contexts.set(`${session} ${id}`, auxData?.frameId);
    },
    'Runtime.exceptionThrown': ({ exceptionDetails: e }, session) => {
      const text = (e.exception?.description ?? `${e.text} ${e.exception?.value ?? ''}`).split('\n')[0].trim();
      this.#error(text, e.url, session, e.executionContextId, e.stackTrace);
    },
    'Runtime.consoleAPICalled': ({ type, args, stackTrace, executionContextId }, session) => {
      if (type !== 'error' && type !== 'assert') return;
      this.#error(wordsOf(args), stackTrace?.callFrames[0]?.url, session, executionContextId, stackTrace);
    },
    'Log.entryAdded': ({ entry }, session) => {
      // Requests that fail are noted by themselves.
      if (entry.level === 'error' && entry.source !== 'network') this.#error(entry.text, entry.url, session);
    },
    'Network.requestWillBeSent': (p, session) => {
      this.began ??= p.timestamp;
      const { url, method } = p.request;
      // After a redirect it is of every site on the way.
      const request = Object.assign(this.requests.get(p.requestId) ?? {}, { url, method });
      request.place = this.places.of(request, { frame: p.frameId, session, urls: [url, p.documentURL] });
      this.requests.set(p.requestId, request);
      if (p.type === 'Document' && p.frameId === this.page) this.document = request;
      if (/^https?:/.test(p.request.url)) this.busy.add(p.requestId);
    },
    'Network.responseReceived': ({ requestId, response }, session) => {
      if (response.status >= 400) this.#fail(requestId, `status ${response.status}`, session);
    },
    'Network.loadingFinished': ({ requestId }) => this.busy.delete(requestId),
    'Network.loadingFailed': ({ requestId, errorText, blockedReason, canceled }, session) => {
      this.busy.delete(requestId);
      // A page that changes its mind has not failed.
      if (!canceled) this.#fail(requestId, blockedReason ? `blocked: ${blockedReason}` : errorText, session);
    },
    'Page.loadEventFired': ({ timestamp }) => {
      if (!this.loaded) this.loadMs = Math.round((timestamp - this.began) * 1000);
      this.loaded = true;
    },
    'Target.targetCrashed': ({ targetId }) => {
      const who = NAMES[this.kinds.get(targetId)] ?? 'a process';
      this.died.push({ who, place: this.places.of({}, this.where.get(targetId) ?? {}) });
    },
  };
  /** Every message of the browser. */
  hear(method, params, session) {
    this.places.hear(method, params, session);
    const { type, targetId } = params.targetInfo ?? {};
    if (/^Target\.(targetCreated|attachedToTarget)$/.test(method)) this.kinds.set(targetId, type);
    if (method === 'Target.attachedToTarget') {
      const isFrame = type === 'iframe' || type === 'page';
      this.where.set(targetId, isFrame ? { frame: targetId } : { session: params.sessionId });
    }
    if (method.startsWith('Network.')) this.lastNews = Date.now();
    this.on[method]?.(params, session);
  }
  kinds = new Map(); // By target
  where = new Map(); // By target: its { frame } or { session }
  page; // The target of the page, which is its outermost frame too
  document; // The request for it
  #contexts = new Map(); // Session and number -> frame
  #error(text, url = '', session, context, trace) {
    const frame = this.#contexts.get(`${session} ${context}`);
    const callers = [];
    for (let s = trace; s; s = s.parent) callers.push(...s.callFrames.map((c) => c.url));
    // The browser names another frame in the text itself: Blocked a frame with origin "…".
    const urls = [url, ...callers, ...addressesIn(text)];
    this.errors.push({ text, url, place: this.places.of({}, { frame, session, urls }) });
  }
  #fail(id, why, session) {
    const request = this.requests.get(id) ?? { url: '', method: '', place: this.places.of({}, { session }) };
    this.failed.push({ ...request, why });
  }

  /**
   * What may be told, and in `left_out` how many things may not. `mayTell(place)` decides, as for a saved session.
   * `out` is what was seen of the page as a whole.
   */
  told(out, session, mayTell) {
    const split = (list) => Object.groupBy(list, ({ place }) => (mayTell(place) ? 'shown' : 'hidden'));
    const [errors, failed, died, requests] = [this.errors, this.failed, this.died, [...this.requests.values()]].map(
      split,
    );
    const url = this.document?.url;
    const isShown = mayTell(this.places.of({}, { frame: this.page, session, urls: [url] }));
    // Its text is that of all its frames, and whatever loads or dies in it keeps it from being ready.
    const isReadable = isShown && mayTell(this.places.inPage(session, url));
    const isWhole = isReadable && !died.hidden && !requests.hidden;
    const { title, text, page_height, page_width, window_width, unreachable, stuck, finished, ...rest } = out;
    const left = [errors, died, requests].reduce((n, { hidden = [] }) => n + hidden.length, isReadable ? 0 : 1);
    const plain = ({ shown = [] }) => shown.map(({ place: _, ...one }) => one);
    return {
      ...rest,
      ...(isReadable && { title, text }),
      ...(isWhole && { stuck, finished, load_ms: this.loadMs }),
      ...(isShown && { page_height, page_width, window_width }),
      ...(mayTell(this.document?.place ?? []) && { unreachable }),
      errors: plain(errors),
      failed: plain(failed),
      died: plain(died).map(({ who }) => who),
      requests: requests.shown?.length ?? 0,
      ...(left && { left_out: left }),
    };
  }
}

// Everything is listened to before a frame or worker starts, so nothing at its beginning is missed.
async function watch(cdp, notes) {
  const inner = [];
  const setup = async (session, type) => {
    // Workers do not know all of these.
    const send = (method, params) => cdp.send(method, params, session).catch(() => {});
    const jobs = ['Network.enable', 'Runtime.enable', 'Log.enable', 'Page.enable'].map((m) => send(m));
    jobs.push(send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }));
    if (type !== 'page') jobs.push(send('Runtime.runIfWaitingForDebugger'));
    await Promise.all(jobs);
  };
  cdp.onEvent((method, params, session) => {
    if (method === 'Target.attachedToTarget') {
      const { type, targetId } = params.targetInfo;
      if (type === 'iframe') inner.push({ session: params.sessionId, frame: targetId, parent: session });
      if (type !== 'page') setup(params.sessionId, type);
    }
    notes.hear(method, params, session);
  });
  await cdp.send('Target.setDiscoverTargets', { discover: true, filter: [{}] });
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  notes.page = targetId;
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  await setup(sessionId, 'page');
  return { session: sessionId, inner };
}

async function untilQuiet(notes, { seconds, timeout, gone }) {
  const start = Date.now();
  const quiet = () => notes.loaded && !notes.busy.size && Date.now() - notes.lastNews > QUIET;
  while (!gone() && !notes.died.length && Date.now() - start < timeout) {
    if (Date.now() - start >= seconds * 1000 && quiet()) return true;
    await sleep(50);
  }
  return false;
}

// What the page shows, or nothing when it does not answer.
function looks(cdp, session, inner) {
  const asked = Promise.all([pageText(cdp, session, inner), cdp.send('Page.getLayoutMetrics', {}, session)]);
  return Promise.race([asked.catch(() => null), sleep(PATIENCE)]);
}

// `during` is for tests: it may do something to the page once it has loaded. `mayTell(place)` leaves out what is of a
// hidden site.
export async function visit(
  url,
  { program, record, headless, args = [], seconds = 5, timeout = 30000, during, mayTell = () => true } = {},
) {
  const browser = await launch({ program, record, headless, args, shields: true });
  const { cdp } = browser;
  const notes = new Notes();
  let gone = false;
  let main;
  cdp.closed.then(() => {
    gone = true;
  });
  const out = { browser: browser.product, recorded: browser.recording };
  try {
    const { session, inner } = await watch(cdp, notes);
    main = session;
    const { errorText } = await cdp.send('Page.navigate', { url }, session);
    if (errorText) out.unreachable = errorText;
    else {
      await during?.(cdp, session);
      out.finished = await untilQuiet(notes, { seconds, timeout, gone: () => gone });
      const answer = notes.died.some(({ who }) => who === 'the page') ? null : await looks(cdp, session, inner);
      if (answer) Object.assign(out, shownBy(answer));
      else if (!notes.died.length && !gone) out.stuck = true;
    }
  } catch (e) {
    if (!gone) throw e;
  } finally {
    if (gone) notes.died.push({ who: 'the browser', place: [] });
    await browser.close();
  }
  return notes.told(out, main, mayTell);
}

function shownBy([{ visible, frames }, { cssContentSize: size, cssLayoutViewport: view }]) {
  return {
    title: frames[0]?.title ?? '',
    text: visible.map((v) => v.text).filter(Boolean),
    page_height: Math.round(size.height),
    page_width: Math.round(size.width),
    window_width: view.clientWidth,
  };
}
