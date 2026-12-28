// Opens a page once in a fresh browser and notes what a person would call broken: errors, failed requests, processes
// that died, what the page shows and how long it took. It looks and never touches the page.
import { launch } from './browser.js';
import { pageText } from './pagetext.js';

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

// What one visit saw, filled in by the events of the debugging interface.
class Notes {
  errors = []; // { text, url }
  failed = []; // { url, method, why }
  died = [];
  requests = new Map();
  busy = new Set();
  lastNews = Date.now();
  loaded = false;
  began;

  on = {
    'Runtime.exceptionThrown': ({ exceptionDetails: e }) => {
      const text = (e.exception?.description ?? `${e.text} ${e.exception?.value ?? ''}`).split('\n')[0].trim();
      this.errors.push({ text, url: e.url ?? '' });
    },
    'Runtime.consoleAPICalled': ({ type, args, stackTrace }) => {
      if (type !== 'error' && type !== 'assert') return;
      this.errors.push({ text: wordsOf(args), url: stackTrace?.callFrames[0]?.url ?? '' });
    },
    'Log.entryAdded': ({ entry }) => {
      // Requests that fail are noted by themselves.
      if (entry.level === 'error' && entry.source !== 'network')
        this.errors.push({ text: entry.text, url: entry.url ?? '' });
    },
    'Network.requestWillBeSent': (p) => {
      this.began ??= p.timestamp;
      this.requests.set(p.requestId, { url: p.request.url, method: p.request.method });
      if (/^https?:/.test(p.request.url)) this.busy.add(p.requestId);
    },
    'Network.responseReceived': ({ requestId, response }) => {
      if (response.status >= 400) this.#fail(requestId, `status ${response.status}`);
    },
    'Network.loadingFinished': ({ requestId }) => this.busy.delete(requestId),
    'Network.loadingFailed': ({ requestId, errorText, blockedReason, canceled }) => {
      this.busy.delete(requestId);
      // A page that changes its mind has not failed.
      if (!canceled) this.#fail(requestId, blockedReason ? `blocked: ${blockedReason}` : errorText);
    },
    'Page.loadEventFired': ({ timestamp }) => {
      if (!this.loaded) this.loadMs = Math.round((timestamp - this.began) * 1000);
      this.loaded = true;
    },
    'Target.targetCrashed': ({ targetId }) => this.died.push(NAMES[this.kinds.get(targetId)] ?? 'a process'),
  };
  kinds = new Map(); // By target
  #fail(id, why) {
    this.failed.push({ url: '', method: '', ...this.requests.get(id), why });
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
      notes.kinds.set(targetId, type);
      if (type !== 'page') setup(params.sessionId, type);
    }
    if (method === 'Target.targetCreated') notes.kinds.set(params.targetInfo.targetId, params.targetInfo.type);
    if (method.startsWith('Network.')) notes.lastNews = Date.now();
    notes.on[method]?.(params);
  });
  await cdp.send('Target.setDiscoverTargets', { discover: true, filter: [{}] });
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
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

// `during` is for tests: it may do something to the page once it has loaded.
export async function visit(url, { program, record, headless, args = [], seconds = 5, timeout = 30000, during } = {}) {
  const browser = await launch({ program, record, headless, args, shields: true });
  const { cdp } = browser;
  const notes = new Notes();
  let gone = false;
  cdp.closed.then(() => {
    gone = true;
  });
  const out = { browser: browser.product, recorded: browser.recording };
  try {
    const { session, inner } = await watch(cdp, notes);
    const { errorText } = await cdp.send('Page.navigate', { url }, session);
    if (errorText) out.unreachable = errorText;
    else {
      await during?.(cdp, session);
      out.finished = await untilQuiet(notes, { seconds, timeout, gone: () => gone });
      const answer = notes.died.includes('the page') ? null : await looks(cdp, session, inner);
      if (answer) Object.assign(out, shownBy(answer));
      else if (!notes.died.length && !gone) out.stuck = true;
    }
  } catch (e) {
    if (!gone) throw e;
  } finally {
    if (gone) notes.died.push('the browser');
    await browser.close();
  }
  const { errors, failed, died, loadMs } = notes;
  return { ...out, errors, failed, died, requests: notes.requests.size, load_ms: loadMs };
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
