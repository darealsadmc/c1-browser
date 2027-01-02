// Turns the C++ recorder's records into live-view items: which script, on which page, read or wrote what.
// Values of cookies and stored data stay in the recording and are not put on the screen or in the item.
import { HIDDEN } from './sites.js';
import { CookieAnswers } from './cookie-answers.js';
import { Causes } from './cause.js';
import { ConsoleLines } from './console-lines.js';
import { Totals, newCalls } from './counts.js';
import { cutOf } from './cut-values.js';
import { LastCounts } from './last-counts.js';
import { TOOK_AWAY, listening } from './listeners.js';
import { WrittenTexts, makerOf } from './made-scripts.js';
import { Buffer } from './platform.js';
import { Places } from './places.js';
import { PropertyReads, nameAt } from './property-reads.js';
import { RecordingReader } from './recording.js';
import { styleOf } from './style-askers.js';
import { didOf, readCall } from './wasm.js';

// What `document.cookie = text` asks for, read the way browsers do: name before the first "=", attributes after ";".
export function parseCookie(text, now = Date.now()) {
  const [pair, ...rest] = text.split(';'),
    eq = pair.indexOf('='),
    attr = Object.fromEntries(
      rest.map((a) => {
        const i = a.indexOf('=');
        return i < 0 ? [a.trim().toLowerCase(), ''] : [a.slice(0, i).trim().toLowerCase(), a.slice(i + 1).trim()];
      }),
    );
  const value = (eq < 0 ? pair : pair.slice(eq + 1)).trim(),
    age = attr['max-age'] !== undefined && /^-?\d+$/.test(attr['max-age']) ? Number(attr['max-age']) : null,
    expires = attr.expires === undefined ? NaN : Date.parse(attr.expires);
  return {
    name: eq < 0 ? '' : pair.slice(0, eq).trim(),
    value,
    size: value.length,
    domain: attr.domain,
    path: attr.path,
    rules: attr,
    removes: age !== null ? age <= 0 : expires <= now,
  };
}

// Why the network service refused a cookie, from net/cookies/cookie_inclusion_status.cc, in words.
const REFUSED = {
  HTTP_ONLY: 'a script may not set an HttpOnly cookie',
  SECURE_ONLY: 'a Secure cookie needs https',
  DOMAIN_MISMATCH: 'this site may not set cookies for that domain',
  INVALID_DOMAIN: 'this site may not set cookies for that domain',
  SAMESITE_STRICT: 'SameSite forbids it inside another site',
  SAMESITE_LAX: 'SameSite forbids it inside another site',
  SAMESITE_UNSPECIFIED_TREATED_AS_LAX: 'without SameSite=None it is forbidden inside another site',
  SAMESITE_NONE_INSECURE: 'SameSite=None needs Secure',
  USER_PREFERENCES: 'the settings of the browser block it',
  THIRD_PARTY_PHASEOUT: 'cookies of other sites are blocked',
  FAILURE_TO_STORE: 'the browser could not store it',
  NONCOOKIEABLE_SCHEME: 'this kind of address has no cookies',
  OVERWRITE_SECURE: 'it would replace a Secure cookie without https',
  OVERWRITE_HTTP_ONLY: 'the server has an HttpOnly cookie of that name',
  INVALID_PREFIX: 'the rules for names with __Secure- or __Host- are not met',
  INVALID_PARTITIONED: 'Partitioned needs Secure',
  NAME_VALUE_PAIR_EXCEEDS_MAX_SIZE: 'name and value are longer than 4096 bytes',
  ATTRIBUTE_VALUE_EXCEEDS_MAX_SIZE: 'an attribute is too long',
  DISALLOWED_CHARACTER: 'it holds a character that is not allowed',
  NO_COOKIE_CONTENT: 'it has no name and no value',
};
export const refusal = (text) =>
  [
    ...new Set([...text.matchAll(/\bEXCLUDE_([A-Z_]+)/g)].map((m) => REFUSED[m[1]] ?? `the browser's rule ${m[1]}`)),
  ].join('; ');
const PEER_DATA = { 1: 'text', 2: 'binary', 3: 'description', 4: 'candidate' }; // Of WebRTC, see engine/record_format.h
const AT_ONCE = 20;
const BY_NAME = 1; // In the flags of ApiCall: no function was called, a property was named
const BUSY = 2; // The same: it builds or moves the page, so only its first calls are told
const MORE = 1; // In the flags of ApiAnswer: a stream is read in parts
const DONE_BY_NAME = {
  setItem: 'set by name',
  setProperty: 'set by name',
  removeItem: 'deleted by name',
  in: 'looked for by name',
  item: 'read by index',
  keys: 'listed',
  values: 'listed',
};
const STORED = { name: 'Storage.getItem', group: 'Storage' };
const isStored = ({ counted }) => counted.api.replace(' by name', '') === STORED.name;
const PATIENCE = 3000; // The verdict comes from another process, some 100 ms after the write.

// What the watched interfaces in engine/api_calls.h tell a page about its visitor. The first match wins.
const GROUPS = [
  ['Packing', /^(JSON|SubtleCrypto|TextEncoder|CompressionStream)\b|^(Window|WorkerGlobalScope)\.btoa$/],
  [
    'Storage',
    /^(Storage|StorageManager|CookieStore|IDB\w+|CacheStorage|Cache)(\.|$)|^(Document\.cookie|Window\.(localStorage|sessionStorage|indexedDB|caches|cookieStore|name|openDatabase))$/,
  ],
  ['WebGL and GPU', /^(WebGL|GPU)/],
  ['Canvas', /Canvas|^TextMetrics/],
  ['Audio', /Audio|^AnalyserNode|^DynamicsCompressor/],
  ['Battery', /^BatteryManager|^Navigator\.getBattery/],
  [
    'Movement and input',
    /^(UIEvent|MouseEvent|PointerEvent|WheelEvent|KeyboardEvent|InputEvent|Touch|Device(Motion|Orientation)|Gamepad)|^Event\.|^Window\.(scroll[XY]|page[XY]Offset)$|^listener for (mouse|pointer|touch|key|wheel|scroll|click|dblclick|contextmenu|device|input|drag|focus|blur|gamepad)/,
  ],
  ['Page events', /^listener for /],
  ['Screen and window', /^(Screen|VisualViewport|MediaQueryList)|^Window\./],
  ['Network address', /^RTC|^NetworkInformation|^Navigator\.connection/],
  [
    'Permissions and media',
    /^(Permission|MediaDevice|MediaCapabilities|HTMLMediaElement|MediaSource|MediaRecorder|SpeechSynthesis|Geolocation|Notification)/,
  ],
  ['Fonts', /^FontFace|^Window\.queryLocalFonts|^Document\.fonts/],
  ['Time zone and language', /^Intl|^Date\.(get|to)/],
  ['Timing', /^(Performance|MemoryInfo)|^Date\.now|^chrome\.(loadTimes|csi)$/],
  ['Randomness', /^Crypto/],
  ['Element sizes', /^(Element|HTMLElement|Range|SVGTextContentElement)\./],
  ['Page state', /^Document\./],
  ['Browser and device', /^/],
];
export const groupOf = (api) => GROUPS.find(([, r]) => r.test(api))[0];

const SHORT = 200;
// One line of text for a recorded value. Bytes are shown as hex.
export function show(value, kind = '') {
  if (kind === 'boolean') return String(!!value);
  // Of a cut value the recording has less than there was, and the length has to be that of the whole one.
  const { size = value?.length, unit = 'characters' } = cutOf(kind) ?? {};
  const length = size > value?.length ? `first ${value.length} of ${size} ${unit}` : `${size} characters`;
  const isLong = value?.length > SHORT || size > value?.length;
  if (/^json\b/.test(kind)) return isLong ? `${value.slice(0, SHORT)}... (${length})` : value;
  if (Buffer.isBuffer(value) && value.length)
    return `${kind} ${value.subarray(0, 32).toString('hex')}${value.length > 32 ? '...' : ''}`;
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string')
    return isLong ? `${JSON.stringify(`${value.slice(0, SHORT)}...`)} (${length})` : JSON.stringify(value);
  return kind;
}

// Numbers up to 11 belong to the browser itself (isolated_world_ids.h); extensions come after.
const worldName = (r) => r.name || `${r.world <= 11 ? 'Brave itself' : 'an extension'} (world ${r.world})`;

// A window of the browser itself, above all the one that shows this. The recorder leaves them out by their process, but
// Chromium can open one in a process that is recorded already.
const OF_BROWSER = /^(chrome(-untrusted)?|brave|devtools):/;

// A script of a site the person has hidden: no name, address, line or function.
const NOBODY = { url: HIDDEN, fn: '', line: 0, column: 0, isHidden: true };

const wroteIt = (method) => {
  if (method === 'uncaught') return 'an error was thrown and nobody caught it';
  return method === 'rejected'
    ? 'a promise was rejected and nobody took care of it'
    : `a script called console.${method}`;
};

export class EngineItems {
  #reader;
  #bad = [];
  #scripts = new Map();
  #realms = new Map();
  #functions = new Map();
  #outside = new Map();
  #asked = new Map();
  #console = new ConsoleLines();
  #sampled = new Set();
  #sent = new Map();
  #early = new Map();
  #undecided = [];
  #newest = 0;
  #causes = new Causes();
  #workers = new Set();
  #totals = new Totals();
  #last = new LastCounts();
  #keep;
  #byName = new PropertyReads();
  #texts = new WrittenTexts();
  #uncounted = new Set(); // Threads of an older browser, whose last numbers of calls are not written
  #scriptOf;
  #hides;
  #namesRead = new Map(); // By place
  // `keep` stores a script and returns its number in the store, `scriptOf` gives what has a number: { source, line,
  // column }. `hides` says of a script or a place { url, home, frame, mark } whether nothing of it may be told.
  constructor(keep = () => undefined, reader = new RecordingReader(), scriptOf = () => undefined, hides = () => false) {
    this.#hides = hides;
    this.#keep = keep;
    this.#reader = reader;
    this.#scriptOf = scriptOf;
  }
  seen = () => {}; // Hears every record before it is understood.
  nextPart() {
    this.#reader.nextPart();
  }
  finish() {
    return [...this.#reader.finish(), ...this.#bad];
  }
  #answers = new CookieAnswers();
  #strays = []; // Cookies whose writer is not known yet
  #decided = null; // The last cookie of a script that was told
  cookies = new Set(); // Every cookie name a script has written so far.
  // Processes whose numbers of calls are only least numbers, and why; see last-counts.js.
  get least() {
    return this.#last.least;
  }
  get untold() {
    return this.#last.untold;
  }
  get problems() {
    return [...this.#reader.problems, ...this.#bad];
  }

  // The same line doing the same thing again in one piece becomes a count.
  feed(bytes) {
    const out = new Map();
    // One record that cannot be understood must not take the others down with it.
    for (const r of this.#reader.feed(bytes))
      try {
        this.#newest = Math.max(this.#newest, r.time / 1e6);
        this.seen(r);
        this.#one(r, out);
      } catch (e) {
        if (this.#bad.length < 100)
          this.#bad.push(`${r.kind} ${r.process}:${r.stream}:${r.sequence} was not understood: ${e.message}`);
      }
    this.#release(out);
    return [...out.values()];
  }
  /** The number of the script that made this one, which `keep` was given. Call it at the end. */
  makerOf(script) {
    const starter = (url) => this.#causes.starter(url, script.mark?.slice(0, 2).join(':'));
    return makerOf(script, { why: () => this.why(script), texts: this.#texts, starter });
  }
  // What started the code an item came from, from the inside out.
  why({ cause, first, sender }) {
    if (sender)
      return [
        ...sender.stack.slice(1).map((who) => ({ what: 'called from', who })),
        ...this.#causes.why(...sender.cause),
      ];
    return first && !cause[1] ? [] : this.#causes.why(...cause);
  }
  // An item the way it is shown and saved: with what happened, who did it, and everything that led to it.
  told({ frame, home: _, deeper, stack, time, cause, first, sender, raw, ...i }) {
    const why = this.why({ cause, first, sender });
    // Everything one piece of the page's work did has the same number.
    if (cause) i.task = cause.join(':');
    if (deeper) i.deeper = true;
    if (i.kind === 'run') return { ...i, why };
    if (i.kind === 'console' && i.left) return { ...i, why: [] };
    const did =
      i.kind === 'wasm'
        ? didOf(i)
        : i.kind === 'console'
          ? wroteIt(i.name)
          : i.kind === 'message'
            ? i.how === 'sent'
              ? `a script sent a message with ${i.name}`
              : 'a message arrived'
            : i.kind === 'store'
              ? `a script used ${i.api}`
              : i.how.startsWith('was')
                ? `${i.name} ${i.how}; a script had asked`
                : `a script ${i.how} ${i.name}`;
    return {
      ...i,
      why: [
        { what: did, who: i.who },
        ...(i.from ? [{ what: 'sent by', who: i.from.who ?? { url: i.from.url } }] : []),
        ...stack.slice(1).map((who) => ({ what: 'called from', who })),
        ...(deeper ? [{ gap: 'more callers than are kept' }] : []),
        ...why,
      ],
    };
  }
  // What was still waiting for a verdict when the recording ended.
  rest() {
    const out = new Map();
    this.#release(out, true);
    this.#restOver(out);
    return [...out.values()];
  }
  #restOver(out) {
    const left = this.#last.rest();
    this.#untold(out, left);
    for (const at of this.#byName.threads) this.#threadOver(out, at, [], undefined, left);
  }
  // Time is measured in the recording: a busy computer can hand us the verdict late, although it came at once. When the
  // recording says nothing more, our own clock decides.
  #release(out, all = false) {
    const late = (time, since) => this.#newest - time > PATIENCE || performance.now() - since > 5 * PATIENCE;
    const over = (w) => late(w.item.time, w.since);
    while (this.#strays.length && (all || late(this.#strays[0].time, this.#strays[0].since)))
      this.#stray(out, this.#strays.shift());
    while (this.#undecided.length && (all || over(this.#undecided[0])))
      this.#cookie(out, { ...this.#undecided.shift().item, stored: false });
  }
  #named(at, stack) {
    return (stack ?? []).map((s) =>
      this.#scripts.get(`${at}:${s.script}`)?.isHidden
        ? NOBODY
        : {
            url: '',
            ...this.#scripts.get(`${at}:${s.script}`),
            line: s.line,
            column: s.column,
            fn: '',
            ...this.#functions.get(`${at}:${s.script}:${s.line}:${s.column}`),
          },
    );
  }
  #one(r, out) {
    this.#answers.feed(r);
    const at = `${r.process}:${r.stream}`,
      f = r.fields;
    const hides = (url) =>
      this.#hides({
        url,
        home: this.#realms.get(`${at}:${r.realm}`),
        frame: this.#realms.get(`${at}:${r.realm}`)?.frame,
        mark: [r.process],
      });
    if (r.kind === 'ScriptSeen') this.#scripts.set(`${at}:${f.script}`, hides(f.url) ? NOBODY : { url: f.url ?? '' });
    if (r.kind === 'FunctionSeen')
      this.#functions.set(`${at}:${f.script}:${f.line}:${f.column}`, {
        fn: f.name,
        ...(f.end && { range: [f.offset, f.end] }),
      });
    if (r.kind === 'RealmBegin') this.#realms.set(`${at}:${r.realm}`, f);
    if (OF_BROWSER.test(this.#realms.get(`${at}:${r.realm}`)?.url)) return;
    if (r.kind === 'StreamBegin' && f.type === 'worker') this.#workers.add(at);
    if (r.kind === 'RealmBegin' && this.#workers.has(at))
      this.#causes.workerBegan(at, { url: f.url, place: f.path, time: r.time });
    if (r.kind === 'StreamBegin') {
      this.#last.begin(at, r.process, f.flags ?? 0);
      if (!this.#last.knows(at)) this.#uncounted.add(at);
    }
    if (r.kind === 'StreamEnd') {
      this.#threadOver(out, at, this.#last.end(at), r);
      return;
    }
    if (r.kind === 'RingEnd') {
      const left = this.#last.gone(r.process, { counting: f.total, lost: f.count });
      this.#untold(out, left);
      for (const thread of this.#byName.threads)
        if (thread.startsWith(`${r.process}:`)) this.#threadOver(out, thread, [], r, left);
      return;
    }
    if (r.kind === 'AnswerText') {
      this.#byName.text(at, r.realm, f);
      return;
    }
    if (r.kind === 'Answers') {
      this.#readByName(out, r, at);
      return;
    }
    if (r.kind === 'Counts') {
      this.#counts(out, r, at);
      return;
    }
    if (r.kind === 'Cause') {
      this.#causes.add(
        at,
        f,
        this.#named(at, f.stack),
        { ...this.#scripts.get(`${at}:${f.script}`), inWorker: this.#workers.has(at) },
        hides(),
      );
      return;
    }
    if (r.kind === 'CookieOutcome') {
      this.#verdict(r, out);
      return;
    }
    if (r.kind === 'ApiAnswer') {
      const key = `${at}:${f.edge}`;
      const { before, ...q } = this.#asked.get(key) ?? {};
      if (!q.kind) return;
      const mark = before?.mark ?? [r.process, r.stream, r.sequence];
      const value = before ? Buffer.concat([before.value, f.value]) : f.value;
      if (f.flags & MORE) this.#asked.set(key, { ...q, before: { value, mark } });
      else this.#asked.delete(key);
      out.set(`${at}:answer:${f.edge}`, {
        ...q,
        how: f.result ? 'was answered' : 'was refused',
        count: 1,
        time: r.time / 1e6,
        mark,
        raw: { ...q.raw, value, kind: f.valueKind },
        ...(q.group !== 'Storage' && { value: show(value, f.valueKind) }),
      });
      return;
    }
    if (
      ![
        'CookieWrite',
        'ApiCall',
        'ScriptCompiled',
        'MessageSend',
        'MessageReceive',
        'RequestStart',
        'PeerData',
        'Run',
        'Pause',
        'WasmCall',
        'Looked',
        'Console',
      ].includes(r.kind)
    )
      return;
    if (r.kind === 'Looked') {
      out.set(`looked:${at}:${f.task}`, {
        kind: 'looked',
        id: f.task,
        mark: [r.process, r.stream, r.sequence],
        answer: JSON.parse(f.value),
      });
      return;
    }
    // Code put into the page by a separate world still belongs to that world, and so does what it makes.
    const maker = f.parentRealm && this.#realms.get(`${at}:${f.parentRealm}`),
      outside = maker
        ? `${worldName(maker)}, inside the page`
        : f.native
          ? 'the browser or an extension, running as the page'
          : this.#outside.get(`${at}:${f.stack?.[0]?.script}`);
    const stack = this.#named(at, f.stack),
      realm = this.#realms.get(`${at}:${r.realm}`) ?? {};
    const where = {
      who: stack[0],
      stack,
      cause: [at, f.cause],
      frame: realm.frame,
      home: realm,
      url: realm.url,
      time: r.time / 1e6,
      mark: [r.process, r.stream, r.sequence],
      ...(realm.url && !realm.frame && { worker: realm.url }),
      ...(realm.world !== undefined ? { world: worldName(realm) } : outside && { world: outside }),
    };
    if (r.kind === 'RequestStart' && f.name === undefined)
      this.#causes.worker(f.url, at, f.cause, stack, {
        realm: `${at}:${r.realm}`,
        place: realm.path,
        time: r.time,
        isFrame: !!f.frame && f.frame !== realm.frame,
      });
    if (r.kind === 'RequestStart') {
      out.set(`request:${f.name ?? r.sequence}:${at}`, {
        kind: 'request',
        request: f.name,
        address: f.url,
        target: f.frame,
        style: styleOf(f),
        ...where,
      });
      return;
    }
    if (r.kind === 'PeerData') {
      const bytes = Buffer.from(f.value);
      out.set(`peer:${where.mark}`, {
        kind: 'peer',
        channel: f.channel,
        label: f.name ?? '',
        type: PEER_DATA[f.type],
        sent: !!f.flags,
        size: f.total,
        bytes,
        ...where,
      });
      return;
    }
    if (r.kind === 'Pause') {
      if (f.type === 2) {
        out.set(`go on:${at}:${f.task}`, { kind: 'pause', over: true, key: `${at}:${f.task}`, mark: where.mark });
        return;
      }
      const vars = JSON.parse(f.locals.toString('utf8'));
      out.set(`pause:${at}:${f.task}`, {
        kind: 'pause',
        key: `${at}:${f.task}`,
        name: f.api && f.api !== f.name ? `${f.api}.${f.name.replace(/^(get|set) /, '')}` : `new ${f.name}`,
        vars,
        ...(f.offset !== undefined && {
          place: { tape: f.count, api: f.api && f.api !== f.name ? `${f.api}.${f.name}` : f.name, call: f.offset },
        }),
        ...(f.reason && { before: JSON.parse(f.reason) }),
        ...where,
      });
      return;
    }
    if (r.kind === 'Console') {
      const scriptOf = (script) => this.#scripts.get(`${at}:${script}`);
      const line = this.#console.read(f, { realm: `${at}:${r.realm}`, time: where.time, scriptOf });
      if (!line) return;
      if (line.of !== undefined) line.of = [r.process, r.stream, line.of];
      out.set(`console:${where.mark}`, { ...line, ...where });
      return;
    }
    if (r.kind === 'WasmCall') {
      const call = readCall(f),
        key = JSON.stringify([
          'wasm',
          at,
          r.realm,
          f.type,
          f.script,
          f.function,
          call.args && [stack[0], call.args, call.value, call.threw],
        ]),
        same = out.get(key);
      if (same) {
        same.count = call.count;
        same.total = call.total;
      } else out.set(key, { kind: 'wasm', ...call, ...where });
      return;
    }
    if (r.kind === 'Run') {
      const key = `run:${at}:${r.realm}:${f.cause}:${f.script}:${f.line}:${f.column}:${f.type}`,
        ms = f.total / 1e6,
        same = out.get(key);
      if (same) {
        same.count += f.count;
        same.ms += ms;
        return;
      }
      const fn = Buffer.isBuffer(f.name) ? f.name.toString('utf8') : f.type ? '(top level)' : '(no name)';
      out.set(key, {
        kind: 'run',
        count: f.count,
        ms,
        ...where,
        first: !!f.type,
        who: this.#scripts.get(`${at}:${f.script}`)?.isHidden
          ? NOBODY
          : { url: '', ...this.#scripts.get(`${at}:${f.script}`), line: f.line, column: f.column, fn },
      });
      return;
    }
    if (r.kind === 'MessageSend' || r.kind === 'MessageReceive') {
      const mine = { kind: 'message', name: f.api, ...where },
        arrived = (m, from) =>
          out.set(`message:${f.edge}:${m.mark}`, {
            ...m,
            how: 'received',
            from: { ...(from.who && { who: from.who }), url: from.url, mark: from.mark },
            sender: { stack: from.stack, cause: from.cause, home: from.home },
            value: from.value,
          });
      // Sender and receiver write into different streams, so the arrival can be read first.
      if (r.kind === 'MessageReceive') {
        const from = this.#sent.get(f.edge);
        if (from) arrived(mine, from);
        else this.#early.set(f.edge, [...(this.#early.get(f.edge) ?? []), mine]);
        return;
      }
      mine.value = show(f.value, f.valueKind);
      mine.raw = { value: f.value, kind: f.valueKind };
      this.#sent.set(f.edge, mine);
      this.#causes.sent(f.edge, at, f.cause, mine.who, stack);
      out.set(`message:${f.edge}`, { ...mine, how: 'sent' });
      for (const waiting of this.#early.get(f.edge) ?? []) arrived(waiting, mine); // A broadcast has many receivers.
      this.#early.delete(f.edge);
      return;
    }
    if (r.kind === 'ScriptCompiled') {
      const url = f.url || f.name || '',
        kind =
          f.type === 2
            ? 'wasm'
            : f.type === 1
              ? 'eval'
              : (/^(blob|data):/.exec(url)?.[1] ?? (url ? 'url' : 'anonymous'));
      const inline = kind === 'url' && !!(f.line || f.column); // It begins somewhere in a file, which is HTML
      const script = this.#keep({
        ...where,
        url,
        kind,
        inline,
        source: f.source ?? '',
        line: f.line,
        column: f.column,
        failed: f.result === 0,
      });
      this.#scripts.set(
        `${at}:${f.script}`,
        hides(url) ? NOBODY : { url, ...(script !== undefined && { script }), ...(inline && { inline }) },
      );
      if (outside) this.#outside.set(`${at}:${f.script}`, outside);
      return;
    }
    if (r.kind === 'ApiCall') {
      this.#byName.call(at, r.realm, f);
      this.#texts.add(f, stack[0]?.script);
      const word = /^(get|set) /.exec(f.name)?.[1],
        made = !f.api || f.api === f.name,
        listens = listening(f),
        isIdle = f.name === 'addEventListener' && !listens;
      const api = listens ? listens.name : made ? `new ${f.name}` : `${f.api}.${word ? f.name.slice(4) : f.name}`,
        group =
          isIdle || listens?.how === TOOK_AWAY
            ? 'Page events'
            : f.flags & BUSY
              ? 'Page building'
              : groupOf(made ? f.name : api);
      const isNamed = !!(f.flags & BY_NAME);
      const counted = {
        api: `${f.api}.${f.name}${isNamed ? ' by name' : ''}`,
        name: f.name === 'addEventListener' ? 'EventTarget.addEventListener' : api,
        group,
      };
      const known = this.#last.knows(at),
        fresh = known ? this.#last.call(at, { sequence: r.sequence, ...f }, counted, where) : newCalls(f.count);
      const total = !known && this.#totals.add(at, counted.api, f.total, r.time / 1e6);
      if (total) this.#count(out, counted, { ...total, ...where, time: total.time });
      if (f.count === undefined) {
        // Except input: how often it is sampled is the point.
        if (group === 'Movement and input' && this.#sampled.has(`${at}:${api}`))
          out.set(`${at}:total:${api}`, {
            kind: 'take',
            group,
            name: api,
            how: 'kept reading',
            count: f.total,
            ...where,
          });
        return;
      }
      this.#sampled.add(`${at}:${api}`);
      // Every record is an event of its own: what came between two equal calls is part of the trace.
      const raw = {
        value: f.value,
        kind: f.valueKind,
        args: (f.arguments ?? []).map((a) => a.value),
        kinds: (f.arguments ?? []).map((a) => a.kind),
        mark: where.mark,
      };
      if (f.edge) this.#asked.set(`${at}:${f.edge}`, { kind: 'take', group, name: api, raw, ...where });
      out.set(`api:${where.mark}`, {
        kind: 'take',
        group,
        name: api,
        how: isNamed
          ? (DONE_BY_NAME[f.name] ?? 'read by name')
          : listens
            ? listens.how
            : word === 'set'
              ? 'set'
              : word
                ? 'read'
                : 'called',
        count: fresh,
        raw,
        ...where,
        ...(group !== 'Storage' && {
          value: show(f.value, f.valueKind),
          args: (f.arguments ?? []).map((a) => show(a.value, a.kind)),
        }),
      });
      return;
    }
    const c =
      f.api === 'document.cookie'
        ? parseCookie(f.value)
        : {
            name: f.name,
            value: f.value,
            size: f.value?.length ?? 0,
            domain: f.domain,
            rules: { ...(f.path && { path: f.path }), ...(f.domain && { domain: f.domain }) },
            removes: f.api === 'cookieStore.delete',
          };
    this.cookies.add(c.name);
    const item = {
      kind: 'store',
      by: 'script',
      api: f.api,
      name: c.name,
      size: c.size,
      domain: c.domain || new URL(realm.url ?? 'about:blank').hostname,
      rules: c.rules,
      removes: c.removes,
      count: 1,
      deeper: f.count > f.stack.length,
      raw: { value: c.value },
      ...where,
    };
    if (f.result === 0)
      this.#cookie(out, { ...item, stored: false, refused: true, because: 'this page may not use cookies' });
    else this.#undecided.push({ process: r.process, name: c.name, value: c.value, item, since: performance.now() });
  }
  #count(out, { name, group }, { n, time, since, frame, home, url, worker, world, mark }) {
    const key = `count:${mark[0]}:${mark[1]}:${frame}:${url}:${world}:${name}:${time}`;
    const same = out.get(key);
    if (same) same.n += n;
    else
      out.set(key, {
        kind: 'count',
        name,
        group,
        n,
        time,
        ...(since !== undefined && { since }),
        frame,
        home,
        url,
        mark,
        ...(worker && { worker }),
        ...(world && { world }),
      });
  }
  // How often things were called since the thread said so last. `later` is for an event that came before: its line did
  // the same again.
  #counts(out, r, at) {
    const f = r.fields,
      realm = this.#realms.get(`${at}:${r.realm}`) ?? {},
      time = r.time / 1e6,
      since = (r.time - f.offset) / 1e6;
    const { calls, lines } = this.#last.counts(at, r.realm, f);
    const where = {
      time,
      since,
      frame: realm.frame,
      home: realm,
      url: realm.url,
      mark: [r.process, r.stream, r.sequence],
      ...(realm.url && !realm.frame && { worker: realm.url }),
      ...(realm.world !== undefined && { world: worldName(realm) }),
    };
    for (const { counted, n } of calls) this.#count(out, counted, { ...where, n });
    const called = calls.filter(isStored).reduce((sum, { n }) => sum + n, 0);
    this.#countByName(out, this.#byName.counted(at, r.realm, called), where);
    for (const { sequence, n } of lines)
      out.set(`later:${at}:${sequence}:${r.sequence}`, { kind: 'later', of: [r.process, r.stream, sequence], n, time });
  }
  #countByName(out, n, where) {
    if (n) this.#count(out, STORED, { ...where, n });
  }
  // Values that a page read as localStorage.name. The recording has them among the answers for a replay, with the line
  // but without what started it, and the time is the one when they were written down.
  #readByName(out, r, at) {
    const realm = this.#realms.get(`${at}:${r.realm}`) ?? {};
    const place = { frame: realm.frame, home: realm, url: realm.url, time: r.time / 1e6 };
    const isWorker = realm.url && !realm.frame;
    for (const { id, place: line, count, value, again, isRest } of this.#byName.answers(
      at,
      r.realm,
      r.fields.value,
      r.sequence,
    )) {
      const mark = [r.process, r.stream, id];
      if (again) {
        const key = `later:${mark}:${r.sequence}`;
        const n = again + (out.get(key)?.n ?? 0);
        out.set(key, { kind: 'later', of: mark, n, time: place.time });
        continue;
      }
      const stack = this.#named(at, [line]);
      const name = this.#nameRead(stack[0]);
      const raw = {
        value,
        kind: value === undefined ? 'null' : 'string',
        args: name === undefined ? [] : [name],
        kinds: name === undefined ? [] : ['string'],
        mark,
      };
      out.set(`api:${mark}`, {
        kind: 'take',
        group: STORED.group,
        name: STORED.name,
        how: 'read by name',
        count,
        ...(isRest ? { isRest, value: '(more values of this line, only counted)' } : { raw }),
        who: stack[0],
        stack,
        cause: [at, 0],
        ...place,
        mark,
        ...(isWorker && { worker: realm.url }),
        ...(realm.world !== undefined && { world: worldName(realm) }),
      });
    }
  }
  // Written there as .name or ['name'], or nothing when the name was worked out.
  #nameRead(who) {
    const place = `${who.script}:${who.line}:${who.column}`;
    if (!this.#namesRead.has(place)) {
      const script = this.#scriptOf(who.script);
      const isText = typeof script?.source === 'string';
      const offset = isText ? new Places(script.source, script).offsetOf(who) : undefined;
      this.#namesRead.set(place, isText ? nameAt(script.source, offset) : undefined);
    }
    return this.#namesRead.get(place);
  }
  #threadOver(out, at, left, r, all = left) {
    this.#untold(out, left);
    const unsaid = all.filter(isStored).reduce((sum, { n }) => sum + n, 0);
    for (const [number, n] of this.#byName.end(at, { unsaid, counts: !this.#uncounted.has(at) })) {
      const realm = this.#realms.get(`${at}:${number}`) ?? {};
      const isWorker = realm.url && !realm.frame;
      this.#countByName(out, n, {
        time: r ? r.time / 1e6 : this.#newest,
        frame: realm.frame,
        home: realm,
        url: realm.url,
        mark: [...at.split(':').map(Number), 0],
        ...(isWorker && { worker: realm.url }),
        ...(realm.world !== undefined && { world: worldName(realm) }),
      });
    }
  }
  // What a thread could not say itself any more, but its other records do.
  #untold(out, list) {
    for (const { counted, n, where } of list) this.#count(out, counted, { ...where, n });
  }
  // The same line writing the same cookie again in one piece becomes a count.
  #cookie(out, item) {
    const key = JSON.stringify([
        'cookie',
        item.mark?.slice(0, 2),
        item.url,
        item.request,
        item.answer,
        item.name,
        item.domain,
        item.rules?.path,
        item.removes,
        item.stored,
        item.because,
        item.stack?.[0],
      ]),
      same = out.get(key);
    if (same) {
      same.count++;
      same.size = item.size;
      same.mark = item.mark;
    } else out.set(key, item);
  }
  // The browser process tells what became of a cookie, but not which line wrote it. The page told that.
  #verdict(r, out) {
    const f = r.fields;
    const { name, value, ...line } = f.source === undefined ? f : parseCookie(f.source);
    const verdict = { stored: !!f.result, ...(!f.result && { refused: true, because: refusal(f.reason) }) };
    const time = r.time / 1e6;
    const told = { process: r.process, name, value, url: f.url, task: f.task, time, verdict, since: performance.now() };
    const isServer = f.request !== undefined || f.task !== undefined;
    const mine = isServer ? [] : this.#undecided.filter((w) => w.process === r.process && w.name === name);
    // Every page of a service worker's site is told the same at once.
    const isSame = (t) =>
      t &&
      t.name === name &&
      t.value === value &&
      t.url === f.url &&
      t.task === f.task &&
      (f.task === undefined || t.process !== r.process) && // One request can set the same cookie at two of its hops
      Math.abs(t.time - time) < AT_ONCE;
    const write = mine.find((w) => w.value === value) ?? mine[0];
    if (write) {
      this.#undecided.splice(this.#undecided.indexOf(write), 1);
      this.#cookie(out, { ...write.item, ...verdict });
      this.#decided = told;
      this.#strays = this.#strays.filter((s) => !isSame(s));
      return;
    }
    told.item = {
      kind: 'store',
      by: 'server',
      ...(f.request && { request: f.request }),
      name,
      size: value.length,
      domain: line.domain || new URL(f.url).hostname,
      httpOnly: !!(f.flags & 2),
      rules: line.rules ?? { ...(f.path && { path: f.path }) },
      removes: f.source === undefined ? f.expires <= Date.now() : line.removes,
      count: 1,
      time,
      stack: [],
      url: f.url,
      mark: [r.process, 0, 0],
      isPrivate: !!(f.flags & 8),
      ...verdict,
    };
    if (f.request) {
      this.cookies.add(name);
      this.#cookie(out, told.item);
      return;
    }
    // Its answer, or the line of a script that wrote it, can be read a moment later.
    if (![this.#decided, ...this.#strays].some(isSame)) this.#strays.push(told);
  }
  // A cookie nobody was seen writing. When an answer of its address set it, it is that one. Otherwise it is not known.
  #stray(out, { item, verdict, process, name, value, task }) {
    const write =
      task === undefined && this.#undecided.find((w) => w.process === process && w.name === name && w.value === value);
    if (write) {
      this.#undecided.splice(this.#undecided.indexOf(write), 1);
      this.#cookie(out, { ...write.item, ...verdict });
      return;
    }
    this.cookies.add(name);
    const answer = this.#answers.find(item.url, name, item.time, task);
    // Scripts cannot write an HttpOnly cookie, and have no request, so then it was a server all the same.
    const unsure = item.httpOnly || task !== undefined ? 'request' : 'writer';
    this.#cookie(out, { ...item, ...(answer ? { answer } : { unsure }) });
  }
}
