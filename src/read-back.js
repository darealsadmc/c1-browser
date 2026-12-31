// A replay gives the recorded result of a call also when the page now puts something else into it: a changed text is
// "encrypted" to the recorded bytes, and a cookie reads as it did then. With nothing changed that is right. With one
// answer changed it hides what follows from it, so here is found which results that can be.
//
// Two reasons are kept apart. `input`: what the page put in was seen to be another. `hidden`: the recording does not
// hold everything that goes in, such as a key or what is drawn, so nobody can say.
import { ANSWER } from './answers.js';
import { AnswerBook } from './tape.js';
import { pieces } from './replay.js';
import { RecordingReader } from './recording.js';

// `writes`: calls that decide a later result. Without it only the arguments of the call itself do.
// `shared`: pages and frames of one site have it together.
const FAMILIES = [
  {
    results: /^Storage\./,
    writes: /^Storage\.(setItem|removeItem|clear)$/,
    shared: true,
    hidden: true, // localStorage.name = value is in no record of older builds
    keyed: true,
  },
  {
    results: /^(Document\.get cookie|CookieStore\.\w+)$/,
    writes: /^(document\.cookie|cookieStore\.\w+)$/, // As CookieWrite names them
    shared: true,
  },
  { results: /^SubtleCrypto\./, hidden: true },
  {
    results:
      /^(HTMLCanvasElement\.|TextMetrics\.|(Offscreen)?CanvasRenderingContext2D\.|WebGL2?RenderingContext\.(readPixels|getBufferSubData)$)/,
    writes: /^(Offscreen)?CanvasRenderingContext2D\.(fillText|measureText|isPointInPath)$/,
    hidden: true,
  },
  { results: /^(AudioBuffer|AnalyserNode|DynamicsCompressorNode)\./, hidden: true },
  {
    results:
      /^((HTML|SVGTextContent)?Element|CSSStyleDeclaration|DOMRect(ReadOnly)?|IntersectionObserverEntry|MediaQueryList|VisualViewport)\./,
    hidden: true,
  },
  { results: /^Window\.get (scroll[XY]|page[XY]Offset)$/, hidden: true },
  { results: /^WebGL2?RenderingContext\.(getParameter|getInternalformatParameter)$/ },
  { results: /^(NavigatorUAData\.getHighEntropyValues|MediaCapabilities\.\w+)$/ },
  { results: /^(HTMLMediaElement\.canPlayType|(MediaSource|MediaRecorder)\.isTypeSupported)$/ },
];
const familyOf = (api) => FAMILIES.find((f) => f.results.test(api));

// "SubtleCrypto.encrypt result 3" is what became of the fourth promise of this API.
function resultOf(name) {
  const promise = /^(.+) result (\d+)$/.exec(name);
  return promise ? { api: promise[1], index: Number(promise[2]) } : { api: name };
}

const plain = (v) => (Buffer.isBuffer(v) ? v.toString('hex') : v);
const inputOf = (f) => JSON.stringify((f.arguments ?? []).map((a) => [plain(a.value) ?? null, a.kind ?? '']));

/** What a replay was given and what went into it: { pages, calls }. `pages` are those of an AnswerBook. */
export class Inputs {
  #book = new AnswerBook();
  #calls = [];
  #scripts = new Map();
  #functions = new Map();

  add(r) {
    this.#book.add(r);
    const f = r.fields;
    const at = `${r.process}:${r.stream}`;
    if (r.kind === 'ScriptCompiled') this.#scripts.set(`${at}:${f.script}`, f.url || f.name || '');
    else if (r.kind === 'ScriptSeen') this.#scripts.set(`${at}:${f.script}`, f.url ?? '');
    else if (r.kind === 'FunctionSeen') this.#functions.set(`${at}:${f.script}:${f.line}:${f.column}`, f.name);
    else if (r.kind === 'CookieWrite') this.#put(r, f.api, JSON.stringify([f.name ?? '', f.value ?? '']));
    else if (r.kind === 'ApiCall' && f.count !== undefined)
      this.#put(r, f.api ? `${f.api}.${f.name}` : f.name, inputOf(f));
  }
  #put(r, api, input) {
    const at = `${r.process}:${r.stream}`;
    const [top] = r.fields.stack ?? [];
    this.#calls.push({
      api,
      input,
      realm: `${at}:${r.realm}`,
      time: r.time,
      call: r.fields.call,
      total: r.fields.total,
      key: r.fields.arguments?.[0]?.value,
      ...(top && { at, top }),
    });
  }
  #who({ at, top }) {
    if (!top) return undefined;
    const fn = this.#functions.get(`${at}:${top.script}:${top.line}:${top.column}`) ?? '';
    return { url: this.#scripts.get(`${at}:${top.script}`) ?? '', line: top.line, column: top.column, fn };
  }
  done() {
    const realms = this.#book.realms();
    const pages = new Map(realms.map((r) => [`${r.process}:${r.stream}:${r.realm}`, r.tape]));
    const calls = this.#calls.map((c) => ({ ...c, page: pages.get(c.realm) ?? 0, who: this.#who(c) }));
    return { realms, calls: calls.sort((a, b) => a.time - b.time) };
  }
}

export function inputsOf(file) {
  const inputs = new Inputs();
  const reader = new RecordingReader();
  for (const { bytes } of pieces(file)) for (const r of reader.feed(bytes)) inputs.add(r);
  return inputs.done();
}

const byPage = (calls) => Map.groupBy(calls, (c) => c.page);
const same = (a, b) => a?.api === b?.api && a?.input === b?.input;

// The time of the first of these calls that had another input than in the run with nothing changed. A call that is
// missing now shows at the next one, or right after the last.
function firstOther(before, now) {
  let first = Infinity;
  const [old, other] = [byPage(before), byPage(now)];
  for (const page of new Set([...old.keys(), ...other.keys()])) {
    const [a, b] = [old.get(page) ?? [], other.get(page) ?? []];
    const n = Math.max(a.length, b.length);
    let i = 0;
    while (i < n && same(a[i], b[i])) i++;
    if (i < n) first = Math.min(first, b[i]?.time ?? (b.at(-1)?.time ?? -1) + 1);
  }
  return first;
}

// The keys of storage that were written otherwise. Null when everything was cleared or a key is not known.
function otherKeys(before, now) {
  const count = new Map();
  const add = (list, by) => {
    for (const c of list) count.set(`${c.api}\n${c.input}`, { c, n: (count.get(`${c.api}\n${c.input}`)?.n ?? 0) + by });
  };
  add(before, -1);
  add(now, 1);
  const keys = new Set();
  for (const { c, n } of count.values()) {
    if (!n) continue;
    if (c.api.endsWith('.clear') || c.key === undefined) return null;
    keys.add(String(c.key));
  }
  return keys;
}

// How many calls of this API are surely over at `time`. Only some calls of a line that repeats itself have a record, so
// it can be fewer than there were.
function callsBefore(calls, isPromise, time) {
  const over = calls.filter((c) => c.time < time);
  return isPromise ? over.length : Math.max(0, ...over.map((c) => (c.call ?? -1) + 1));
}

/**
 * The results that the changed run was given although they may belong to another input: [{ api, page, call, because,
 * who }], one for each call or, with `count`, for several in a row. `before` and `now` come from inputsOf(); `change`
 * names the API that got another answer, and is left out when it was the code that changed.
 */
export function readBack(before, now, change) {
  const since = change ? changedAt(now.calls, change) : Infinity;
  const out = [];
  const writes = new Map(FAMILIES.filter((f) => f.writes).map((f) => [f, writesOf(f, before, now)]));
  for (const realm of now.realms) {
    if (!realm.tape) continue;
    for (const [name, runs] of realm.apis) {
      const { api, index } = resultOf(name);
      const family = familyOf(api);
      if (!family) continue;
      const mine = (list) => list.filter((c) => c.page === realm.tape && c.api === api);
      const calls = mine(now.calls);
      const isPromise = index !== undefined;
      const because = reasons(family, mine(before.calls), calls, isPromise, since, writes.get(family)?.(realm.tape));
      for (const run of runs) {
        if (run.real) continue;
        const first = isPromise ? index : run.first;
        for (const part of parts(first, isPromise ? 1 : run.count, because))
          out.push({ name, api, page: realm.tape, ...part, who: (whoOf(calls, part, isPromise) ?? run.place)?.who });
      }
    }
  }
  return out;
}

function changedAt(calls, { api, call }) {
  const mine = calls.filter((c) => c.api === api);
  const before = call ? mine.filter((c) => (c.call ?? 0) <= call - 1) : mine.slice(0, 1);
  return (call ? before.at(-1) : before[0])?.time ?? 0;
}

function writesOf(family, before, now) {
  const wrote = (list, page) => list.filter((c) => (family.shared || c.page === page) && family.writes.test(c.api));
  return (page) => {
    const [a, b] = [wrote(before.calls, page), wrote(now.calls, page)];
    const time = firstOther(a, b);
    return { time, keys: time < Infinity && family.keyed ? otherKeys(a, b) : null };
  };
}

// Says of a call, by its number, why its result may not fit, or nothing.
function reasons(family, before, calls, isPromise, since, wrote) {
  const hiddenFrom = family.hidden && since < Infinity ? callsBefore(calls, isPromise, since) : Infinity;
  const ownFrom = callsBefore(calls, isPromise, firstOther(before, calls));
  const own = firstOther(before, calls) < Infinity ? ownFrom : Infinity;
  const wroteFrom = wrote && wrote.time < Infinity ? callsBefore(calls, isPromise, wrote.time) : Infinity;
  // With a record for every call, the ones with the same input are known too.
  const isWhole = calls.length > 0 && calls.length === calls.at(-1).total;
  const isOther = (n) => n >= own && !(isPromise && isWhole && same(before[n], calls[n]));
  const isTouched = (n) => {
    if (n < wroteFrom) return false;
    const key = calls.find((c) => c.call === n)?.key;
    return !wrote.keys || key === undefined || wrote.keys.has(String(key));
  };
  return (n) => (isOther(n) || isTouched(n) ? 'input' : n >= hiddenFrom ? 'hidden' : undefined);
}

function parts(first, count, because) {
  const out = [];
  for (let n = first; n < first + count; n++) {
    const why = because(n);
    const last = out.at(-1);
    if (!why) continue;
    if (last && last.because === why && last.call + last.count === n) last.count++;
    else out.push({ call: n, count: 1, because: why });
  }
  return out;
}

const whoOf = (calls, { call }, isPromise) => (isPromise ? calls[call] : calls.findLast((c) => c.call <= call));

/**
 * For makeTapes(): from the first of these results on, the calls of that API in that page are answered by the browser
 * and not from the recording. A tape without an answer does that.
 */
export function letReal(found, realms) {
  const first = new Map();
  for (const { page, api, call } of found) {
    const key = `${page}\n${api}`;
    first.set(key, Math.min(call, first.get(key) ?? Infinity));
  }
  return (run, realm) => {
    const { api, index } = resultOf(run.api);
    const from = first.get(`${realms.indexOf(realm) + 1}\n${api}`) ?? Infinity;
    const real = { ...run, kind: ANSWER.notKept, number: undefined, text: undefined };
    if (index !== undefined) return index < from ? run : real;
    const kept = Math.min(run.count, Math.max(0, from - run.first));
    if (kept === run.count) return run;
    // A run only knows the line of its first call.
    const rest = { ...real, first: run.first + kept, count: run.count - kept, place: kept ? undefined : run.place };
    return kept ? [{ ...run, count: kept }, rest] : rest;
  };
}
