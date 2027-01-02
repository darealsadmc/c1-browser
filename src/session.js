// Everything a recording says, as one growing list of what each page did. Feed it the bytes as they are written; it
// returns what is new or changed. The C1 page inside the browser runs on this, without Node and without a debugging
// connection.
import { afterStyle } from './style-askers.js';
import { whoSet } from './cookie-answers.js';
import { Buffer } from './platform.js';
import { deedOf } from './deeds.js';
import { howItEnded } from './endings.js';
import { Ahead } from './ahead.js';
import { laterOf } from './console-lines.js';
import { EngineItems } from './engine.js';
import { Flows } from './flows.js';
import { markOf } from './leave-out.js';
import { errorOf } from './names.js';
import { Peers } from './peers.js';
import {
  HiddenPlaces,
  hidesSites,
  isOut,
  NO_ASKER,
  Owners,
  PRIVATE,
  SENT_IN_PRIVATE,
  sitesOf,
} from './hidden-places.js';
import { HIDDEN, readdressed } from './sites.js';
import { md5 } from './digests.js';
import { Unasked } from './unasked.js';
import { summary } from './visits.js';
import { Wire } from './wire.js';

const MOVE_TIME = 5000; // Between a script asking for a new document and the network hearing of it, in milliseconds.
const BODY_ROOM = 200 << 20;
const RAW_ROOM = 60 << 20;
const LOOKS = 500; // Answers about variables that are kept
const TYPES = {
  document: 'page',
  iframe: 'page',
  frame: 'page',
  script: 'script',
  worker: 'script',
  sharedworker: 'script',
  serviceworker: 'script',
  style: 'style',
  image: 'image',
  font: 'font',
  audio: 'media',
  video: 'media',
  empty: 'data',
};

const header = (list, name) => list?.find(([k]) => k.toLowerCase() === name)?.[1];
const headerLines = (text) =>
  (text ?? '')
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const i = l.indexOf(': ');
      return [l.slice(0, i), l.slice(i + 2)];
    });
const plain = (url) => (url ?? '').split('#')[0];
const named = (f) => (f.isHidden ? f : { ...f, fn: f.fn || (f.range ? '(no name)' : '(top level)') });
const KEPT_ANSWERS = 2000;
const isOwn = (url) => /^(chrome|devtools|brave):/.test(url ?? '');

const isDocumentOf = ({ hops, begun }, { at, realm }) =>
  plain(hops.at(-1).url) === plain(realm.url) && at >= begun && at < begun + 30000;

export class Session {
  items = [];
  pages = new Map(); // By frame number of the outermost frame
  stepBytes = 0; // Of the steps of V8 in the recording, which src/vm-desk.js reads
  visits = []; // Every document that was opened in a tab: { page, url, since, process }
  finished = []; // Requests in the order in which their end was read
  late = []; // Requests that were told only when their page was known, in that order
  ended = new Set(); // Page processes that are gone
  totals = []; // Calls of every API by the engine's counter, without who made them; see counts.js
  scripts = [];
  bodies = new Map(); // By item id
  raws = new Map(); // What was read, whole, by item id
  dropped = { bodies: 0, values: 0 }; // How many of these had to make room
  #rawSize = 0;
  #light;
  #hidden; // Sites whose doings are not to be told
  #places; // Whose the frames and workers are
  #veiled = new Set(); // Pages that show such a site now
  #homes = new WeakMap(); // Item -> the place it happened in
  #private = {
    pages: new Set(),
    sent: new WeakSet(),
    left: { requests: 0, cookies: 0, tasks: new Set(), marks: new Set() },
  }; // Of private windows
  #told; // For `places`: whose everything is, whatever is hidden
  #pauses = new Map();
  #calls = new Map(); // Events of API calls by thread and number of their record
  #crashes = new Map(); // By page, until it is loaded again
  #flows = new Flows(this);
  #ahead = new Ahead((r) => this.#places.ahead(r.fields, r.time));
  #engine = new EngineItems(
    (s) => this.#keepScript(s),
    this.#ahead,
    (id) => this.scripts[id],
    (s) => this.#hides(s),
  );
  #wire = new Wire();
  #peers = new Peers();
  #peerItems = new Map();
  #changed = new Set();
  #sends = new Map(); // By request number of the network service
  #byRequest = new Map();
  #byAnswer = new Map(); // By request of the network service and how often it was sent on, for cookies
  #gave = new Map(); // Request -> the cookies that came with it, until its page is known
  #unasked = new Unasked();
  #askers = new Map();
  #forgotten = new Set(); // Keys of askers that had to make room
  #moves = [];
  #lonely = []; // Requests of the browser process that no page is known for yet
  #unasking = []; // Frames whose document no such request is known for: { at, top, realm }
  #tops = new Map();
  #processPages = new Map();
  #workerPages = new Map();
  looked = new Map(); // What was in variables somebody opened, by the number of the question
  #doubts = [];
  #clock = null;
  #bodySize = 0;
  #room;
  #newest = 0;
  #ending; // Everything wrong with a recording that is over

  // `light` keeps no bodies, values or code: enough to notice that something happened. `room` is how many bytes of each
  // may be kept. Of `hidden` sites only the places in the list remain, empty, so that the numbers of events stay the
  // same for everybody. `places`: also writes down whose each item and script is, for placeOf() and `sites`.
  constructor({ light = false, room = {}, hidden = [], places = false } = {}) {
    this.#hidden = hidden;
    if (places) this.#told = new Owners();
    this.#places = new HiddenPlaces(hidden);
    this.#light = light;
    this.#room = { bodies: BODY_ROOM, values: RAW_ROOM, ...room };
    this.#engine.seen = (r) => this.#record(r);
  }

  get problems() {
    return this.#ending ?? this.#engine.problems;
  }
  // Page processes whose numbers of calls are only least numbers: pid -> old, ended or lost. All others are exact.
  get least() {
    return this.#engine.least;
  }
  // Of those that ended: pid -> names of the APIs that can have been called more often. The others are exact all the
  // same.
  get untold() {
    return this.#engine.untold;
  }
  nextPart() {
    this.#engine.nextPart();
  }

  // Returns the items that are new or changed, oldest first. When it matters whose they are, the last ones wait until
  // the pages of that time are known; `isOver` says that nothing more comes for now.
  feed(bytes, isOver = !this.#hidden.length && !this.#told) {
    this.#ahead.add(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length));
    for (const records of this.#ahead.take(isOver)) this.#take(records);
    const out = [...this.#changed].sort((a, b) => a.id - b.id);
    this.#changed.clear();
    return out;
  }
  #take(records) {
    const doubts = this.#doubts.splice(0);
    for (const i of this.#engine.feed(records)) this.#item(i);
    for (const [item, i] of doubts)
      this.#change(
        item,
        item.kind === 'send' ? this.#whoAsked(item, i, i.stack.map(named)) : { why: this.#engine.told(i).why },
      );
  }

  // Nothing more comes. Adds what was still waiting, and requests without an end as far as they were recorded. Returns
  // what is new or changed.
  end() {
    for (const records of this.#ahead.take(true)) this.#take(records);
    for (const i of this.#engine.rest()) this.#item(i);
    for (const r of this.#wire.rest()) this.#finished(r, this.#at(this.#newest), true);
    // No record says that a data channel was closed. Nothing more can come now.
    for (const item of this.#peerItems.values()) this.#change(item, { done: true });
    this.#ending = this.#engine.finish();
    return this.feed(new Uint8Array(0), true);
  }

  /** Frames and workers that are left out while a site is hidden, because nothing says whose they are. */
  get unknownPlaces() {
    return this.#places.unknown;
  }
  /** Requests and cookies that are left out while a site is hidden, because no record says which page they are of. */
  get unasked() {
    return this.#unasked.left;
  }
  /** What is left out because it is of a private window: how many pages, requests and cookies, and where these are. */
  get leftPrivate() {
    return { pages: isOut([PRIVATE], this.#hidden) ? this.#private.pages.size : 0, ...this.#private.left };
  }
  /** Of a shown page, but left out, because its tab was at a hidden site when they were understood. */
  justBefore = { events: 0, scripts: 0 };
  // The date of the newest record.
  get now() {
    return this.#at(this.#newest);
  }
  // The date of a moment on the recorder's clock, once a record has told it.
  dateAt(ms) {
    return this.#clock === null ? undefined : this.#at(ms);
  }
  #at(ms) {
    return Math.round((ms + (this.#clock ?? 0)) * 10) / 10;
  }
  // `home`: the place it happened in, as the engine names it.
  #add(item, home) {
    item.id = this.items.push(item);
    this.#changed.add(item);
    this.#veil(item, home);
    return item;
  }
  #change(item, more) {
    if (item.veiled) return;
    Object.assign(item, more);
    if (!this.#unasked.isHeld(item)) this.#changed.add(item);
    this.#veil(item);
    const cookies = item.page !== undefined && this.#gave.get(item);
    if (!cookies) return;
    this.#gave.delete(item);
    for (const c of cookies) this.#change(c, { page: item.page });
  }
  #isHidden(url) {
    this.#told?.add(undefined, sitesOf(url));
    return isOut(sitesOf(url), this.#hidden);
  }
  // Everything that decides whether an item is left out says so here, also while nothing is hidden.
  #owned(thing, { url, home, page, pid }) {
    const process = thing?.pid ?? pid;
    this.#told?.add(
      thing,
      sitesOf(url),
      this.#places.of(home, process),
      this.#told.pages.get(page) ?? [],
      this.#private.sent.has(thing) ? [SENT_IN_PRIVATE] : [],
    );
  }
  /** Whose an item or a script is, see hidden-places.js. Undefined when that was not asked for. */
  placeOf(thing) {
    const place = this.#told?.of(thing);
    return place && this.#unasked.has(thing) ? [...place, NO_ASKER] : place;
  }
  /** Every site that hiding would change something for. */
  get sites() {
    return this.#told?.sites;
  }
  #veil(item, home) {
    // An agent may have opened a site that was hidden only later.
    const address = item.kind === 'agent' ? item.value : item.url;
    if (!item.veiled) this.#owned(item, { url: address, home, page: item.page });
    if (home) this.#homes.set(item, home);
    if (item.veiled) return;
    const isOutItself =
      this.#isHidden(address) ||
      this.#places.isOut(home, item.pid) ||
      (this.#private.sent.has(item) && isOut([SENT_IN_PRIVATE], this.#hidden));
    if (!isOutItself && !this.#veiled.has(item.page)) return;
    if (!isOutItself && this.#homes.has(item) && !this.#places.isOut(this.#homes.get(item))) this.justBefore.events++;
    if (!isOutItself) this.#withTab.add(item);
    this.#hide(item);
  }
  #withTab = new WeakSet(); // Hidden for no other reason than where their tab was
  // No record says who asked for it. `record` and `first` as in unasked.js.
  #withhold(item, record, first) {
    const isHeld = hidesSites(this.#hidden) && !item.veiled;
    this.#unasked.add(item, { isHeld, first, record });
    if (!isHeld) return;
    const { id, at, kind } = item;
    this.#changed.delete(item);
    this.#show(id, { id, at, kind, name: '', own: true, veiled: true, stack: [], why: [] });
  }
  #show(id, item) {
    this.items[id - 1] = item;
    this.#changed.add(item);
  }
  // `home`: the place of who asked for it.
  #isAsked(item, home) {
    for (const known of this.#unasked.take(item)) {
      if (known.isHeld) this.#show(known.item.id, known.item);
      if (known.isHeld) this.late.push(known.item);
      // It was hidden while nobody knew who asked, and counted as that. Now it is known to be of a shown page.
      if (known.isHeld && this.#withTab.has(known.item) && home && !this.#places.isOut(home)) this.justBefore.events++;
      this.#veil(known.item, home);
      if (known.body) this.#keepBody(known.item.id, known.body);
    }
  }
  #hide(item) {
    const { id, at, kind } = item;
    for (const key of Object.keys(item)) delete item[key];
    Object.assign(item, { id, at, kind, name: '', own: true, veiled: true, stack: [], why: [] });
    this.bodies.delete(id);
    this.raws.delete(id);
  }
  #pageOf(frame, process) {
    if (frame) return this.#tops.get(frame) ?? frame;
    const all = this.#processPages.get(process);
    return all?.size === 1 ? [...all][0] : undefined;
  }

  // A request or a cookie that says itself that it is of a private window. No page need be known for that.
  #addSent(item, isPrivate, { task, mark }) {
    if (isPrivate) this.#private.sent.add(item);
    this.#add(item);
    if (!isPrivate || !item.veiled) return item;
    const { left } = this.#private;
    if (task !== undefined && !left.tasks.has(task)) left.requests++;
    if (task !== undefined) left.tasks.add(task);
    if (mark !== undefined) {
      left.marks.add(mark);
      left.cookies++;
    }
    return item;
  }

  #record(r) {
    const f = r.fields;
    if (r.kind === 'StreamBegin' || r.kind === 'RealmBegin') this.#places.began(r);
    if (r.kind === 'RealmBegin') {
      this.#places.add(r.process, f, r.time);
      this.#told?.add(undefined, this.#places.of(f, r.process)); // Also a frame in which nothing else happened
    }
    this.#newest = Math.max(this.#newest, r.time / 1e6);
    if (r.kind === 'PartBegin') this.#clock ??= f.value - r.time / 1e6;
    else if (r.kind === 'RealmBegin' && f.frame) this.#realm(r.process, f, r.time / 1e6);
    else if (r.kind === 'RingEnd') this.#gone(r.process);
    else if (r.kind === 'Steps') this.stepBytes += f.value?.length ?? 0;
    else if (r.kind === 'AgentDid') {
      const deed = deedOf(f.name ?? '', f.value);
      if (deed)
        this.#add({
          kind: 'agent',
          at: this.#at(r.time / 1e6),
          page: this.#pageOf(f.frame),
          ...deed,
          stack: [],
          why: [],
        });
    } else if (r.kind === 'PageClosed') this.#closed(this.#pageOf(f.frame), this.#at(r.time / 1e6));
    else if (r.kind === 'ProcessGone') this.#crash(r.process, f, this.#at(r.time / 1e6));
    else if (r.kind.startsWith('Network') || r.kind === 'SocketData') this.#network(r);
  }

  #closed(id, at) {
    const page = this.pages.get(id);
    if (page) this.pages.set(id, { ...page, closed: at });
  }
  #realm(process, f, at) {
    const top = f.top ?? f.frame;
    this.#tops.set(f.frame, top);
    const isPrivate = this.#places.isPrivate(process);
    if (isPrivate) this.#ofWindow(top);
    if (f.frame === top && !f.world && /^(https?|file):/.test(f.url)) {
      this.#told?.pages.set(top, [...sitesOf(f.url), ...(isPrivate ? [PRIVATE] : [])]);
      if (this.#isHidden(f.url) || (isPrivate && isOut([PRIVATE], this.#hidden))) {
        this.#veiled.add(top);
        this.pages.delete(top);
      } else this.#veiled.delete(top);
    }
    if (this.#veiled.has(top)) return;
    const mark = isPrivate && { private: true };
    if (isOwn(f.url)) return;
    this.#processPages.set(process, (this.#processPages.get(process) ?? new Set()).add(top));
    if (f.frame === top && /^(https?|file):/.test(f.url)) {
      // Isolated worlds of extensions come later and are not a new visit.
      const known = this.pages.get(top);
      if (!f.world) this.#backAgain(top);
      if (!f.world) this.visits.push({ page: top, url: f.url, since: this.#at(at), process, ...mark });
      this.pages.set(top, {
        id: top,
        url: f.url,
        process,
        since: f.world && known ? known.since : this.#at(at),
        ...mark,
      });
    }
    // The document of a frame is asked for before the frame can say anything. Two processes write these records, so
    // that of the frame can come first all the same.
    const born = { at, top, realm: f };
    const asked = this.#lonely.findIndex((request) => isDocumentOf(request, born));
    if (asked >= 0) this.#isDocument(this.#lonely.splice(asked, 1)[0], born);
    else if (!f.world && /^(https?|file):/.test(f.url)) {
      this.#unasking.push(born);
      if (this.#unasking.length > 200) this.#unasking.shift();
    }
  }
  // Every document of a private window is private, also an empty one, and it stays so.
  #ofWindow(top) {
    this.#private.pages.add(top);
    if (!this.#told?.pages.has(top)) this.#told?.pages.set(top, [PRIVATE]);
    if (isOut([PRIVATE], this.#hidden)) this.#veiled.add(top);
  }
  #isDocument({ hops }, { top, realm }) {
    this.#isAsked(hops[0], realm);
    for (const hop of hops) this.#change(hop, { page: top, own: undefined });
  }
  // The same for a request that came after its frame.
  #findDocument(request) {
    const born = this.#unasking.findIndex((frame) => isDocumentOf(request, frame));
    if (born < 0) return;
    this.#lonely.splice(this.#lonely.indexOf(request), 1);
    this.#isDocument(request, this.#unasking.splice(born, 1)[0]);
  }

  #network(r) {
    const f = r.fields;
    const ms = r.time / 1e6;
    let item = this.#sends.get(f.task);
    if (r.kind === 'NetworkRequest' && f.url !== undefined) {
      const before = item;
      if (before) this.#change(before, { redirected: this.#isHidden(f.url) ? HIDDEN : f.url });
      const socket = /^wss?:/.test(f.url) || f.method === 'WebTransport';
      item = this.#addSent(
        {
          kind: 'send',
          at: this.#at(ms),
          method: f.method ?? (socket ? 'WebSocket' : 'GET'),
          url: f.url,
          sent: 0,
          received: 0,
          stack: [],
          page: before?.page,
          ...(f.process && { pid: f.process }),
          why: before
            ? [before.veiled ? { what: HIDDEN } : { what: 'the server redirected here', who: { url: before.url } }]
            : [{ gap: 'no script initiator: parser, browser or user' }],
        },
        !!(f.flags & 1),
        { task: f.task },
      );
      this.#sends.set(f.task, item);
      this.#remember(f.task, item, before);
      if (before) this.#redirected(before, item, f.task);
      const same = this.#byRequest.get(f.request);
      if (same && same !== before && same.pid === item.pid) this.#sentBefore.set(item, same);
      if (f.request !== undefined) this.#byRequest.set(f.request, item);
      if (!before) this.#findAsker(item, f, ms, socket);
    } else if (item && r.kind === 'NetworkRequest') {
      const sentHeaders = this.#headers(f.headers);
      const type = TYPES[header(sentHeaders, 'sec-fetch-dest')];
      this.#change(item, {
        ...(!item.wanted && !['WebSocket', 'WebTransport'].includes(item.method) && { method: f.method }),
        sentHeaders,
        type,
        own: type || item.page || item.stack.length ? undefined : item.own,
      });
      const asker = type && this.#untyped.get(item);
      if (asker && !asker.style && afterStyle(type, item.stack, this.scripts[item.stack[0]?.script]))
        this.#change(item, this.#whoAsked(item, asker, item.stack));
      this.#untyped.delete(item);
    } else if (item && r.kind === 'NetworkResponse' && f.encoding === undefined) {
      this.#change(item, {
        status: f.result,
        waited: Math.max(0, this.#at(ms) - item.at),
        cached: !!f.flags || undefined,
        headers: this.#headers(f.headers),
      });
    } else if (item && r.kind === 'NetworkData' && f.flags) item.sent += f.value.length;
    else if (item && r.kind === 'SocketData') {
      this.#change(
        item,
        f.flags & 1 ? { sent: item.sent + f.value.length } : { received: item.received + f.value.length },
      );
    }
    for (const done of this.#wire.feed([r])) this.#finished(done, this.#at(ms));
  }

  #remember(task, item, before) {
    const hop = before ? this.#hops.get(before) + 1 : 0;
    this.#hops.set(item, hop);
    this.#byAnswer.set(`${task}:${hop}`, item);
    if (this.#byAnswer.size > KEPT_ANSWERS) this.#byAnswer.delete(this.#byAnswer.keys().next().value);
  }
  #redirected(before, item, task) {
    this.#before.set(item, before);
    const lonely = this.#lonely.find(({ hops }) => hops.at(-1) === before);
    if (lonely) {
      lonely.hops.push(item);
      this.#findDocument(lonely);
    }
    if (this.#unasked.has(before)) this.#withhold(item, { task }, before);
    else this.#veil(item, this.#homes.get(before));
  }
  #hops = new WeakMap();
  #before = new WeakMap(); // Request -> the one that the server redirected to it
  #sentBefore = new WeakMap(); // Request -> the same one, which the browser had sent already
  // What a server's answer, or somebody nobody saw, did to a cookie.
  #serverCookie(i) {
    const r = this.#byRequest.get(i.request) ?? this.#byAnswer.get(i.answer);
    const { name, domain, rules, size, removes, count, stored, refused, because, httpOnly, unsure, url } = i;
    const mark = markOf(i.mark, i.time);
    const why = r ? [{ what: 'a server sent it with its answer', who: { url: r.url } }] : [{ gap: whoSet(unsure) }];
    const item = this.#addSent(
      {
        kind: 'store',
        at: this.#at(i.time),
        page: r ? r.page : this.#pageOf(undefined, i.mark[0]),
        from: r?.url ?? url,
        by: unsure === 'writer' ? 'unknown' : 'server',
        name,
        domain,
        rules,
        size,
        removes,
        count,
        stored,
        refused,
        because,
        httpOnly,
        stack: [],
        why,
      },
      i.isPrivate,
      { mark },
    );
    if (this.#told) this.#told.add(item, sitesOf(url), (r && this.#told.of(r)) ?? []);
    if (r?.veiled || this.#isHidden(url)) this.#hide(item);
    if (!r || this.#unasked.has(r)) this.#withhold(item, { cookie: mark }, r);
    if (!r || r.page !== undefined) return;
    if (!this.#gave.has(r)) this.#gave.set(r, []);
    this.#gave.get(r).push(item);
  }

  #findAsker(item, f, ms, socket) {
    const key = `${f.process}:${f.request}`;
    let asker = this.#askers.get(key); // It stays: the browser can send the same request again
    if (socket) this.#askers.delete(key); // A socket is sent once, and others are looked for by their address below
    if (!asker) {
      const near = (m) => plain(m.address) === plain(f.url) && Math.abs(m.time - ms) < MOVE_TIME;
      if (socket) {
        // The network service does not know which page process a WebTransport connection is for.
        const isFrom =
          f.method === 'WebTransport' ? (k) => k.includes(':webtransport ') : (k) => k.startsWith(`${f.process}:`);
        const found = [...this.#askers].find(([k, m]) => isFrom(k) && near(m));
        if (found) {
          this.#askers.delete(found[0]);
          asker = found[1];
        }
      } else if (!f.process) {
        const n = this.#moves.findIndex(near);
        if (n >= 0) asker = this.#moves.splice(n, 1)[0];
      }
    }
    if (asker) {
      this.#asked(item, asker);
      return;
    }
    this.#withhold(item, { task: f.task });
    if (this.#forgotten.has(key) && !item.veiled)
      item.why = [{ gap: 'its script asked too long ago to be known here' }];
    if (f.process || socket) {
      item.page = this.#pageOf(undefined, f.process);
      item.wanted = socket ? plain(f.url) : undefined;
      return;
    }
    // The browser asks for documents, but also for itself: updates, lists, its start page.
    item.own = true;
    const request = { hops: [item], begun: ms };
    this.#lonely.push(request);
    if (this.#lonely.length > 200) this.#lonely.shift();
    this.#findDocument(request);
  }

  #asked(item, i) {
    this.#isAsked(item, i.home);
    this.#veil(item, i.home);
    const stack = i.stack.map(named);
    this.#change(item, {
      own: undefined,
      wanted: undefined,
      page: this.#pageOf(i.target ?? i.frame, i.mark[0]) ?? this.#workerPages.get(i.worker),
      pid: i.mark[0],
      ...(i.worker && { worker: i.worker }),
      ...(i.world && { world: i.world }),
      asked: i.mark,
      ...(i.cause && { task: i.cause.join(':') }),
      ...((stack.length || i.style?.sure) && this.#whoAsked(item, i, stack)),
    });
    if (stack.length && !item.type) this.#untyped.set(item, i);
    this.#doubt(item, i);
  }
  #untyped = new WeakMap(); // Requests whose asker came before the kind of thing they ask for
  #whoAsked(item, i, stack) {
    const late = afterStyle(item.type, stack, this.scripts[stack[0]?.script], i.style);
    if (late) return { ...late, why: [...late.why, ...this.#engine.why(i)] };
    return { stack, who: stack[0], why: this.#whyAsked(i, stack) };
  }
  #whyAsked(i, stack) {
    return [
      ...stack.map((who, n) => ({ what: n ? 'called from' : 'a script asked for it', who })),
      ...this.#engine.why(i),
    ];
  }
  // The sender of a message can be a process whose records arrive a moment later. Such a chain is looked at once more.
  #doubt(item, i) {
    if (item.why.some((w) => /^who sent/.test(w.gap ?? ''))) this.#doubts.push([item, i]);
  }

  #finished({ task, id, body, upload, error, socket, hops }, at, unfinished = false) {
    const item = this.#sends.get(task);
    this.#sends.delete(task);
    if (!item) return;
    this.finished.push(item);
    this.#change(item, {
      done: true,
      took: Math.max(0, at - item.at),
      received: socket ? item.received : body.bytes.length,
      ...(error && { error: errorOf({ error: `net error ${error}` }).told }),
      ...(hops.at(-1)?.isRefused && { status: hops.at(-1).status }),
      ...(socket && { closed: socket.closed, messages: socket.messages.length }),
      ...(!socket && !body.whole && { cut: true, ...(body.missing && { missing: body.missing }) }),
      ...(unfinished && { unfinished }),
    });
    if (id !== undefined) setTimeout(() => this.#byRequest.delete(id), 60000).unref?.();
    const nothing = Buffer.alloc(0);
    const uploadOf = (hop) => (hop?.uploads === false ? nothing : upload.bytes);
    this.#bodyOf(item, {
      body: body.bytes,
      packed: body.packed,
      upload: uploadOf(hops.at(-1)),
      messages: socket?.messages,
    });
    let hop = item;
    for (let n = hops.length - 1; hop && n >= 0; n--) {
      if (hop !== item) this.#bodyOf(hop, { body: nothing, upload: uploadOf(hops[n]) });
      if (hops[n].uploads && !socket) this.#change(hop, { sent: upload.bytes.length });
      if (hops[n].uploads && !upload.whole) this.#change(hop, { sentCut: true });
      hop = this.#before.get(hop);
    }
  }
  #bodyOf(item, all) {
    if (this.#unasked.isHeld(item)) this.#unasked.keep(item, all);
    else this.#keepBody(item.id, all);
  }
  // The oldest bodies go first. The recording still has them.
  #keepBody(id, all) {
    if (this.#light || this.items[id - 1]?.veiled) return;
    const size =
      all.body.length +
      all.upload.length +
      (all.messagesSize ?? (all.messages ?? []).reduce((n, m) => n + m.bytes.length, 0));
    if (!size) return;
    this.#bodySize += size - (this.bodies.get(id)?.size ?? 0);
    this.bodies.set(id, { ...all, size });
    for (const [old, b] of this.bodies) {
      if (this.#bodySize <= this.#room.bodies || old === id) break;
      this.bodies.delete(old);
      this.dropped.bodies++;
      this.#bodySize -= b.size;
    }
  }

  // A server names the next address in its answer, and a browser the last one in what it asks.
  #headers(text) {
    const lines = headerLines(text);
    if (!this.#hidden.length && !this.#told) return lines;
    const other = (address) => (this.#isHidden(address) ? HIDDEN : undefined);
    return lines?.map(([name, value]) => [name, readdressed(value, other)]);
  }
  #hides({ url, home, frame, mark }) {
    if (!this.#hidden.length && !this.#told) return false;
    this.#owned(undefined, { url, home, page: this.#pageOf(frame, mark[0]), pid: mark[0] });
    return this.#isHidden(url) || this.#places.isOut(home, mark[0]) || this.#veiled.has(this.#pageOf(frame, mark[0]));
  }
  #keepScript(s) {
    // It keeps its number.
    if (this.#hides(s)) {
      if (s.home && !this.#isHidden(s.url) && !this.#places.isOut(s.home, s.mark[0])) this.justBefore.scripts++;
      this.scripts.push({ id: this.scripts.length, url: '', kind: s.kind, at: this.#at(s.time), veiled: true });
      this.#owned(this.scripts.at(-1), {
        url: s.url,
        home: s.home,
        page: this.#pageOf(s.frame, s.mark[0]),
        pid: s.mark[0],
      });
      return this.scripts.length - 1;
    }
    this.scripts.push({
      id: this.scripts.length,
      url: s.url,
      kind: s.kind,
      source: this.#light ? undefined : s.source,
      line: s.line,
      column: s.column,
      ...(s.inline && { inline: true }),
      page: this.#pageOf(s.frame, s.mark[0]),
      at: this.#at(s.time),
      maker: s.stack?.[0],
      ...(s.failed && { failed: true }),
      ...(s.world && { world: s.world }),
    });
    this.#owned(this.scripts.at(-1), { url: s.url, home: s.home, page: this.scripts.at(-1).page, pid: s.mark[0] });
    return this.scripts.length - 1;
  }

  #item(i) {
    if (isOwn(i.url) && i.kind !== 'send') return;
    if (i.kind === 'request') {
      this.#request(i);
      return;
    }
    if (i.kind === 'peer') {
      this.#peer(i);
      return;
    }
    if (i.kind === 'count') {
      this.#count(i);
      return;
    }
    if (i.kind === 'later') {
      this.#later(i);
      return;
    }
    if (i.kind === 'pause') {
      this.#pause(i);
      return;
    }
    if (i.kind === 'looked') {
      this.looked.set(i.id, i.answer);
      if (this.looked.size > LOOKS) this.looked.delete(this.looked.keys().next().value);
      return;
    }
    const { frame, time } = i;
    if (i.by === 'server') {
      this.#serverCookie(i);
      return;
    }
    const stack = i.kind === 'run' ? [i.who] : i.stack.map(named);
    const told = this.#engine.told(i);
    const item = this.#add(
      {
        at: this.#at(time),
        page: this.#pageOf(frame, i.mark[0]) ?? this.#workerPages.get(i.worker),
        pid: i.mark[0],
        ...told,
        stack,
      },
      i.home,
    );
    this.#veil(item, i.sender?.home); // What a hidden frame said is told nowhere
    this.#keepRaw(item.id, i.raw);
    this.#doubt(item, i);
    if ((i.kind === 'take' && i.count) || i.kind === 'console') this.#keepCall(item, i.mark);
  }
  #keepCall(item, [process, stream, sequence]) {
    const thread = `${process}:${stream}`;
    if (!this.#calls.has(thread)) this.#calls.set(thread, new Map());
    this.#calls.get(thread).set(sequence, item);
  }

  #count({ name, group, n, time, since, frame, home, url, worker, world, mark }) {
    const page = this.#pageOf(frame, mark[0]) ?? this.#workerPages.get(worker);
    if (this.#veiled.has(page) || this.#isHidden(worker) || this.#places.isOut(home, mark[0])) return;
    this.totals.push({
      kind: 'count',
      name,
      group,
      n,
      at: this.#at(time),
      ...(since !== undefined && { since: this.#at(since) }),
      page,
      url,
      pid: mark[0],
      ...(worker && { worker }),
      ...(world && { world }),
    });
  }

  // The line of an event did the same again and nothing was written each time: `again` is how often, until when.
  #later({ of: [process, stream, sequence], n, time, line }) {
    const item = this.#calls.get(`${process}:${stream}`)?.get(sequence);
    if (item && line) this.#change(item, laterOf(line, item.at));
    else if (item) this.#change(item, { again: { n: (item.again?.n ?? 0) + n, until: this.#at(time) } });
  }

  // The oldest values go first, like bodies.
  #keepRaw(id, raw) {
    if (this.#light || !raw || this.items[id - 1]?.veiled) return;
    const sizeOf = (r) => [r.value, ...(r.args ?? [])].reduce((n, v) => n + (v?.length ?? 8), 0);
    this.raws.set(id, raw);
    this.#rawSize += sizeOf(raw);
    for (const [old, r] of this.raws) {
      if (this.#rawSize <= this.#room.values || old === id) break;
      this.raws.delete(old);
      this.dropped.values++;
      this.#rawSize -= sizeOf(r);
    }
  }

  // A page that stands still because somebody asked for it.
  #pause(i) {
    if (i.over) {
      const item = this.#pauses.get(i.key);
      this.#pauses.delete(i.key);
      if (item) this.#change(item, { over: true });
      return;
    }
    const stack = i.stack.map(named);
    this.#pauses.set(
      i.key,
      this.#add(
        {
          kind: 'pause',
          at: this.#at(i.time),
          page: this.#pageOf(i.frame, i.mark[0]) ?? this.#workerPages.get(i.worker),
          pid: i.mark[0],
          name: i.name,
          vars: i.vars,
          place: i.place,
          before: i.before,
          stack,
          who: stack[0],
          why: this.#whyAsked(i, stack),
        },
        i.home,
      ),
    );
  }
  // A page process ended although nobody asked it to. What it did last is where to look.
  #crash(pid, { result, value }, at) {
    const last = this.items.findLast((i) => i.pid === pid);
    const page = this.#pageOf(undefined, pid) ?? last?.page;
    if (page === undefined) return; // It never showed a page.
    const { process } = this.pages.get(page) ?? {};
    const item = this.#add({
      kind: 'crash',
      at,
      page,
      pid,
      ...howItEnded(result, value),
      part: process !== pid || undefined,
      stack: [],
      why: [],
    });
    this.#crashes.set(page, item);
    this.#lastDeed(item);
  }
  #lastDeed(item) {
    const all = this.items.filter((i) => i.pid === item.pid && i.kind !== 'crash');
    // That a script ran is written when it has ended, so after everything it did. It says nothing about the end.
    const did = all.filter((i) => i.kind !== 'run');
    const deeds = did.length ? did : all;
    // Threads are read one after the other, so the time counts and not the order here.
    const latest = (list) => list.reduce((a, b) => (a && a.at > b.at ? a : b), undefined);
    // Brave's own scripts and extensions also run in the page, often last. Where the site was matters more.
    const last = latest(deeds.filter((i) => !i.world)) ?? latest(deeds);
    // Of what is done again and again only the number is written, about once a second: which of them was last is not
    // known.
    const maybe = deeds.filter((i) => i !== last && !i.world === !last.world && i.again?.until >= last.at).length;
    if (last)
      this.#change(item, {
        last: last.id,
        maybeLater: maybe || undefined,
        who: last.who,
        stack: last.stack,
        why: last.why,
      });
    else this.#change(item, { why: [{ gap: 'it had done nothing that is recorded' }] });
  }
  #backAgain(page) {
    const item = this.#crashes.get(page);
    this.#crashes.delete(page);
    if (item) this.#change(item, { over: true });
  }
  #gone(process) {
    // The rest of what it did is read when it is gone, which can be after the news of its end.
    for (const item of this.#crashes.values()) if (item.pid === process) this.#lastDeed(item);
    this.ended.add(process);
    for (const [key, item] of this.#pauses) {
      if (item.pid !== process) continue;
      this.#pauses.delete(key);
      this.#change(item, { over: true });
    }
  }

  // Where a value went, or what a request holds; see flows.js.
  flows(id) {
    return this.#flows.of(id);
  }
  readingsIn(id) {
    return this.#flows.readingsIn(id);
  }
  ends(page) {
    return this.#flows.ends(page);
  }
  left(page, lonely) {
    return this.#flows.left(page, lonely);
  }
  // What this visit to a page did, to compare it with another one.
  visit(page) {
    const { since, url } = this.pages.get(page);
    // The request for the page itself begins a little before the page does.
    const mine = this.items.filter((i) => i.page === page && i.at >= since - MOVE_TIME && !i.own);
    const scripts = this.scripts.filter(
      (s) => s.page === page && s.at >= since && s.kind === 'url' && typeof s.source === 'string',
    );
    return {
      url,
      since,
      summary: summary(
        mine.filter((i) => i.at >= since || i.kind === 'send'),
        scripts.map((s) => [s.url, (s.digest ??= md5(new TextEncoder().encode(s.source)).slice(0, 12))]),
        since,
      ),
    };
  }

  #peer(i) {
    const { item, messages, size, key, isNew } = this.#peers.add(i);
    if (isNew) {
      const stack = i.stack.map(named);
      const page = this.#pageOf(i.frame, i.mark[0]) ?? this.#workerPages.get(i.worker);
      this.#peerItems.set(
        key,
        this.#add(
          {
            at: this.#at(i.time),
            page,
            pid: i.mark[0],
            ...item,
            stack,
            ...(stack.length && { who: stack[0] }),
            why: this.#whyAsked(i, stack),
          },
          i.home,
        ),
      );
    }
    const shown = this.#peerItems.get(key);
    this.#change(shown, item);
    this.#keepBody(shown.id, { body: Buffer.alloc(0), upload: Buffer.alloc(0), messages, messagesSize: size });
    // Now, because it can have to make room for later ones.
    if (i.sent && !this.#light && !shown.veiled) this.#flows.message(shown, messages.at(-1), this.#at(i.time));
  }

  #request(i) {
    if (i.request === undefined) {
      const lonely = this.#lonely.findIndex(
        (l) => plain(l.hops[0].url) === plain(i.address) && Math.abs(l.begun - i.time) < MOVE_TIME,
      );
      this.#workerPages.set(i.address, this.#pageOf(i.frame, i.mark[0]));
      if (lonely >= 0) this.#asked(this.#lonely.splice(lonely, 1)[0].hops[0], i);
      else if (this.#moves.push(i) > 200) this.#moves.shift();
      return;
    }
    const known = this.#byRequest.get(i.request);
    for (let item = known; item; item = this.#sentBefore.get(item)) this.#asked(item, i);
    if (known) {
      this.#keepAsker(i);
      return;
    }
    const socket =
      /^(wss?:|webtransport )/.test(`${i.request?.startsWith?.('webtransport ') ? i.request : i.address}`) &&
      this.#unasked.find(
        (x) =>
          x.id > this.items.length - 500 &&
          x.wanted === plain(i.address) &&
          (x.pid === i.mark[0] || x.method === 'WebTransport'),
      );
    if (socket) {
      this.#asked(socket, i);
      return;
    }
    this.#keepAsker(i);
  }
  #keepAsker(i) {
    const key = `${i.mark[0]}:${i.request}`;
    this.#askers.delete(key); // The newest stands last
    this.#askers.set(key, i);
    // Answers from a page's own memory never reach the network, so their askers wait for nothing.
    if (this.#askers.size <= 2000) return;
    const [oldest] = this.#askers.keys();
    this.#askers.delete(oldest);
    this.#forgotten.add(oldest);
    if (this.#forgotten.size > 50_000) this.#forgotten.delete(this.#forgotten.keys().next().value);
  }
}
