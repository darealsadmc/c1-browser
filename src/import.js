// Turns files of the C++ recorder into a saved session, the same kind `live` saves, without any help from the debugging
// interface.
import fs from 'node:fs';
import path from 'node:path';
import { whoSet } from './cookie-answers.js';
import { laterOf } from './console-lines.js';
import { EngineItems } from './engine.js';
import { NO_ASKER, Owners, PRIVATE, RealmPlaces, SENT_IN_PRIVATE, sitesInHeaders, sitesOf } from './hidden-places.js';
import { errorOf } from './names.js';
import { placeOf } from './opened.js';
import { OrderBook } from './order.js';
import { Peers } from './peers.js';
import { keepTape } from './replay.js';
import { UnkeptBook } from './unkept.js';
import { StoredValues } from './secret-sources.js';
import { afterStyle } from './style-askers.js';
import { ScriptBook } from './script-table.js';
import { SocketBook } from './socket-table.js';
import { AnswerBook } from './tape.js';
import { Wire } from './wire.js';

const J = JSON.stringify,
  PIECE = 8 << 20,
  BODY = 4000;
const TYPES = {
  document: 'Document',
  iframe: 'Document',
  frame: 'Document',
  script: 'Script',
  worker: 'Script',
  sharedworker: 'Script',
  serviceworker: 'Script',
  style: 'Stylesheet',
  image: 'Image',
  font: 'Font',
  audio: 'Media',
  video: 'Media',
  empty: 'Fetch',
};
const header = (list, name) => list?.find(([k]) => k.toLowerCase() === name)?.[1];
const headers = (list) => {
  const o = {};
  for (const [k, v] of list ?? []) o[k] = k in o ? `${o[k]}\n${v}` : v;
  return o;
};
const plain = (url) => url.split('#')[0];
const named = (f) => ({ ...f, fn: f.fn || (f.range ? '(no name)' : '(top level)') });

// What went through a WebSocket, in the shape of a request.
function talk({ messages, closed }) {
  const of = (sent) => messages.filter((m) => m.sent === sent),
    size = (l) => l.reduce((n, m) => n + m.bytes.length, 0),
    last = of(true).at(-1);
  return {
    sent: size(of(true)),
    received: size(of(false)),
    messages: messages.length,
    ...(last?.opcode === 1 && { body: last.bytes.subarray(0, BODY).toString('utf8') }),
    ...(closed && { closed }),
  };
}

// The recording stays with the session, so that exact values can be read and followed later. The browser removes its
// own parts after a while, but not the names we give them here. Only another drive needs a real copy.
function keep(store, instance, files) {
  const place = placeOf(store, instance);
  fs.mkdirSync(files.length > 1 ? place : path.dirname(place), { recursive: true });
  for (const file of files) {
    const to = files.length > 1 ? path.join(place, path.basename(file)) : `${place}.c1rec`;
    try {
      fs.linkSync(file, to);
    } catch {
      fs.copyFileSync(file, to);
    }
  }
}

const NO_CLOCK = 'the recording does not say when it was made; its dates are those of saving it';
export const importRecording = (store, files, opts) => store.whole(() => imported(store, files, opts));
function imported(store, files, { label = 'recorded', url, config = {} } = {}) {
  files = [files].flat();
  const saved = Date.now();
  const instance = store.insert('instances', {
    label,
    url: url ?? '',
    started: new Date(saved).toISOString(),
    config: '{}',
  });
  const wire = new Wire(),
    requests = [],
    frames = new Map(),
    documents = [],
    tops = new Map(),
    items = [],
    pages = new Map(),
    scripts = [];
  let clock = null,
    first = null,
    earliest = Infinity;
  // Whose each thing is, see hidden-places.js. The page counts as it was at that time.
  const realms = new RealmPlaces(),
    owners = new Owners(),
    shownIn = new Map();
  const pageSite = (page, ms) => shownIn.get(page)?.findLast((s) => s.since <= ms)?.sites ?? [];
  const placeAs = (thing, { home, url, page, time, mark }) => {
    owners.add(thing, realms.of(home, mark?.[0]), sitesOf(url), pageSite(page, time));
    return owners.of(thing);
  };
  const wall = (ms) => Math.round(ms + clock);
  const engine = new EngineItems(
    (s) => {
      const id = store.insert('scripts', {
        instance,
        url: s.url,
        kind: s.kind,
        hash: store.put(Buffer.isBuffer(s.source) ? s.source : Buffer.from(s.source)),
        stack: s.stack.length ? J(s.stack) : null,
        line: s.line,
        col: s.column,
        world: s.world,
        failed: s.failed ? 1 : null,
      });
      scripts.push({ ...s, id, source: undefined, text: s.url.startsWith('about:') ? String(s.source) : undefined });
      return id;
    },
    undefined,
    (id) => store.script(id),
    (s) => {
      owners.add(undefined, realms.of(s.home, s.mark?.[0]), sitesOf(s.url));
      return false;
    },
  );
  const answers = new AnswerBook(),
    order = new OrderBook(),
    table = new ScriptBook(),
    sockets = new SocketBook(),
    unkept = new UnkeptBook(),
    stored = new StoredValues();
  engine.seen = (r) => {
    answers.add(r);
    order.add(r);
    table.add(r);
    sockets.add(r);
    unkept.add(r);
    stored.add(r);
    const f = r.fields,
      ms = r.time / 1e6;
    if (r.kind === 'StreamBegin' || r.kind === 'RealmBegin') realms.began(r);
    if (r.kind === 'RealmBegin') {
      realms.add(r.process, f, r.time);
      owners.add(undefined, realms.of(f, r.process));
    }
    const window = r.kind === 'RealmBegin' && realms.isPrivate(r.process) ? [PRIVATE] : [];
    earliest = Math.min(earliest, ms);
    if (r.kind === 'PartBegin') {
      clock ??= f.value - ms;
      first ??= f.value;
    }
    // Brave's own code can be the first to run in a frame, or the only one. It still says that the frame is there.
    if (r.kind === 'RealmBegin' && f.frame) {
      const top = f.top ?? f.frame;
      frames.set(f.frame, top);
      tops.set(r.process, (tops.get(r.process) ?? new Set()).add(top));
      documents.push({ url: plain(f.url ?? ''), page: top, at: ms, realm: f });
      if (f.frame === top && /^(https?|file):/.test(f.url))
        pages.set(top, { id: top, url: f.url, title: '', ...(window.length && { private: true }) });
      if (f.frame === top && !f.world && (window.length || /^(https?|file):/.test(f.url)))
        shownIn.set(top, [...(shownIn.get(top) ?? []), { since: ms, sites: [...sitesOf(f.url), ...window] }]);
    }
    requests.push(...wire.feed([r]));
  };
  const laters = []; // What became of lines of the console
  for (const [i, file] of files.entries()) {
    if (i) engine.nextPart();
    const fd = fs.openSync(file),
      piece = Buffer.alloc(PIECE);
    try {
      for (let n; (n = fs.readSync(fd, piece, 0, PIECE, null));)
        for (const i of engine.feed(Buffer.from(piece.subarray(0, n)))) {
          if (i.kind === 'later' && i.line) laters.push(i);
          else if (i.kind !== 'count' && i.kind !== 'later') items.push(i);
        }
    } finally {
      fs.closeSync(fd);
    }
  }
  items.push(...engine.rest().filter((i) => i.kind !== 'count'));
  requests.push(...wire.rest());
  // Recordings from before 28 December do not say when they were made. Their times then count from the moment of
  // saving.
  const hasClock = clock !== null;
  if (!hasClock && earliest < Infinity) clock = saved - earliest;
  // A worker is on a page, but does not say which. It is only named when its process has just one.
  const only = (process) => {
    const t = tops.get(process);
    return t?.size === 1 ? [...t][0] : undefined;
  };
  const pageOf = (frame, process) => (frame ? (frames.get(frame) ?? frame) : only(process));
  for (const s of scripts) {
    const page = pageOf(s.frame, s.mark[0]);
    store.update('scripts', s.id, {
      target: page ?? null,
      maker: engine.makerOf(s) ?? null,
      place: J(placeAs(s, { ...s, page })),
    });
  }

  // A cookie that a server set, or somebody nobody saw.
  const cookieEvent = ({ stack, deeper, time, mark, answer, unsure, isPrivate, ...i }) => {
    const r = byRequest.get(`${i.request}`) ?? byAnswer.get(answer);
    const by = unsure === 'writer' ? 'unknown' : 'server';
    const event = {
      at: wall(time),
      ...i,
      by,
      page: r ? r.page : pageOf(undefined, mark[0]),
      request: r?.request,
      why: r ? [] : [{ gap: whoSet(unsure) }],
    };
    owners.add(
      event,
      r ? (owners.of(r) ?? []) : [NO_ASKER],
      isPrivate ? [SENT_IN_PRIVATE] : [],
      placeAs(event, { url: i.url, page: event.page, time, mark }),
    );
    return event;
  };
  const events = [],
    byRequest = new Map(),
    byAnswer = new Map(),
    askers = new Map(),
    moves = [];
  for (const i of items)
    if (i.kind === 'request') {
      if (i.request !== undefined) askers.set(`${i.mark[0]}:${i.request}`, i);
      else moves.push(i);
    }
  requests.sort((a, b) => (a.hops[0]?.at ?? 0) - (b.hops[0]?.at ?? 0));
  const talked = [],
    frame = (place, address, { sent, opcode, bytes }) =>
      talked.push({ instance, place: J(place), url: address, direction: sent ? 'sent' : 'received', opcode, bytes });
  for (const r of requests) {
    if (!r.hops.length) continue;
    const begun = r.hops[0].at / 1e6,
      last = r.hops.at(-1),
      dest = header(r.hops.find((h) => h.sent)?.sent, 'sec-fetch-dest');
    let asker = r.id !== undefined ? askers.get(`${r.process}:${r.id}`) : undefined;
    const socket =
      r.socket ?? (/^wss?:/.test(last.url) || r.method === 'WebTransport' ? { messages: [], whole: true } : undefined);
    // A socket's number in the page is not known to the network service, so it is found by its address.
    if (socket) {
      const found = [...askers].find(
        ([k, a]) =>
          (r.method ? k.includes(':webtransport ') : k.startsWith(`${r.process}:`)) &&
          a.address === r.hops[0].url &&
          Math.abs(a.time - begun) < 5000,
      );
      if (found) {
        asker = found[1];
        askers.delete(found[0]);
      }
    }
    if (!asker) {
      const k = moves.findIndex((m) => plain(m.address) === plain(r.hops[0].url) && Math.abs(m.time - begun) < 5000);
      if (k >= 0) asker = moves.splice(k, 1)[0];
    }
    const born = documents.find((d) => d.url === plain(last.url) && d.at >= begun && d.at < begun + 30000);
    const page = asker ? pageOf(asker.target ?? asker.frame, asker.mark[0]) : r.process ? only(r.process) : born?.page,
      stack = (asker?.stack ?? []).map(named),
      own = !r.process && !asker && !born && !TYPES[dest];
    r.hops.forEach((h, n) => {
      const end = n === r.hops.length - 1,
        got = headers(h.got),
        method = r.method ?? (socket ? 'WebSocket' : (h.method ?? 'GET')),
        type = socket
          ? (r.method ?? 'WebSocket')
          : header(h.sent, 'access-control-request-method')
            ? 'Preflight'
            : (TYPES[dest] ?? (own ? 'Browser' : 'Other'));
      if (!asker && !born) owners.add(h, [NO_ASKER]);
      if (r.isPrivate) owners.add(h, [SENT_IN_PRIVATE]);
      const place = placeAs(h, { home: asker?.home ?? born?.realm, url: h.url, page, time: begun, mark: [r.process] });
      owners.add(undefined, sitesInHeaders(h.sent), sitesInHeaders(h.got));
      const came = end ? r.ended : r.hops[n + 1].at; // As in network.js
      const row = store.insert('requests', {
        instance,
        place: J(place),
        target: own ? 'browser' : (page ?? null),
        url: h.url,
        method,
        type,
        req_headers: J(headers(h.sent)),
        initiator: J({ type: stack.length ? 'script' : 'other' }),
        status: h.status ?? null,
        mime: header(h.got, 'content-type')?.split(';')[0] ?? null,
        resp_headers: J(got),
        ...(h.uploads && r.upload.bytes.length && { req_body: store.put(r.upload.bytes) }),
        ...(end && r.body.bytes.length && { resp_body: store.put(r.body.bytes) }),
        ...(end && r.error && { error: errorOf({ error: `net error ${r.error}` }).told }),
        ...(came !== undefined && h.began && !r.error && { moments: J([h.at, h.began, came]) }),
      });
      if (h.uploads && !r.upload.whole)
        store.insert('gaps', { instance, what: 'upload', detail: `request ${row}: part of what was sent was lost` });
      if (end && socket) {
        for (const m of socket.messages) frame(place, h.url, m);
        if (!socket.whole)
          store.insert('gaps', { instance, what: 'socket', detail: `request ${row}: part of its messages was lost` });
      } else if (end && !r.body.whole)
        store.insert('gaps', {
          instance,
          what: 'response-body',
          detail: `request ${row}: ${r.ended ? 'part of the answer was lost' : 'still running when the recording ended'}`,
        });
      if (end && r.body.packed)
        store.insert('gaps', {
          instance,
          what: 'response-body',
          detail: `request ${row}: still packed as ${r.body.packed}`,
        });
      const answered = { page, ...(own ? {} : { request: row }) };
      owners.add(answered, place);
      byAnswer.set(`${r.task}:${n}`, answered);
      if (own) return; // The browser asked for itself. Kept as a request, but no page did it.
      const item = {
        kind: 'send',
        at: wall(h.at / 1e6),
        page,
        request: row,
        method,
        url: h.url,
        type,
        status: h.status,
        cached: h.cached || undefined,
        sent: h.uploads ? r.upload.bytes.length : 0,
        ...(h.uploads && r.upload.bytes.length && { body: r.upload.bytes.subarray(0, BODY).toString('utf8') }),
        received: end ? r.body.bytes.length : 0,
        ...(end && r.error && { error: errorOf({ error: `net error ${r.error}` }).told }),
        ...(socket && talk(socket)),
        ...(stack.length && { who: stack[0], stack, exact: true }),
        why: n
          ? [{ what: 'the server redirected here', who: { url: r.hops[n - 1].url } }]
          : stack.length
            ? engine.why(asker)
            : [{ gap: 'no script initiator: parser, browser or user' }],
      };
      const late = n ? null : afterStyle(type, stack, store.script(stack[0]?.script), asker?.style);
      if (late)
        Object.assign(item, late, {
          stack: late.stack.length ? late.stack : undefined,
          exact: late.stack.length ? true : undefined,
          why: [...late.why, ...item.why],
        });
      if (!page) item.why.push({ gap: 'the page is not known: nothing ran in this frame' });
      owners.add(item, place);
      events.push(item);
      if (!n && r.id !== undefined) byRequest.set(`${r.id}`, item);
    });
  }
  const peers = new Peers(),
    channels = new Map();
  for (const i of items)
    if (i.kind === 'peer') {
      const { item, messages, key, isNew } = peers.add(i),
        stack = i.stack.map(named);
      const page = pageOf(i.frame, i.mark[0]);
      if (isNew)
        channels.set(key, {
          at: wall(i.time),
          page,
          stack,
          ...(stack.length && { who: stack[0] }),
          why: engine.why(i),
        });
      const place = placeAs(Object.assign(channels.get(key), { item }), { ...i, page });
      const m = messages.at(-1);
      frame(place, item.url, m);
      if (!m.whole)
        store.insert('gaps', {
          instance,
          what: 'socket',
          detail: `${item.url}: only the first ${m.bytes.length} of ${m.size} bytes of a message were kept`,
        });
    }
  store.putFrames(talked);
  for (const channel of channels.values()) {
    const { item, ...rest } = channel,
      event = { ...rest, ...item };
    owners.add(event, owners.of(channel));
    events.push(event);
  }
  const lines = new Map(); // Of the console, by their records
  for (const i of items) {
    if (['request', 'peer', 'pause', 'looked'].includes(i.kind)) continue;
    const { frame, time } = i;
    if (i.by === 'server') {
      events.push(cookieEvent(i));
      continue;
    }
    const event = { at: wall(time), page: pageOf(frame, i.mark[0]), ...engine.told(i) };
    owners.add(event, placeAs(event, { ...i, page: event.page }), i.sender ? realms.of(i.sender.home) : []);
    events.push(event);
    if (i.kind === 'console') lines.set(String(i.mark), event);
  }
  for (const { of, line } of laters) {
    const event = lines.get(String(of));
    if (event) Object.assign(event, laterOf(line, event.at));
  }
  events
    .sort((a, b) => a.at - b.at)
    .forEach((e, n) => {
      e.id = n + 1;
    });
  store.saveEvents(instance, events, (e) => owners.of(e));
  keep(store, instance, files);
  if (!hasClock) store.insert('gaps', { instance, what: 'recording', detail: NO_CLOCK });
  for (const p of [...engine.finish(), ...answers.problems])
    store.insert('gaps', { instance, what: 'recording', detail: p });
  store.update('instances', instance, {
    places: J([...owners.sites]),
    url: url ?? ([...pages.values()].find((p) => !p.private) ?? [...pages.values()][0])?.url ?? '',
    ...(first && { started: new Date(first).toISOString() }),
    ended: new Date(events.length ? events.at(-1).at : Date.now()).toISOString(),
    config: J({
      live: true,
      recorded: true,
      ...config,
      ...keepTape(store, answers.realms(), order.threads(), {
        places: realms,
        scripts: table,
        sockets,
        unkept: unkept.readings(),
      }),
      ...stored.keep(store),
      pages: [...pages.values()],
    }),
  });
  return instance;
}
