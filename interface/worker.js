// Reads the recording while the browser writes it, and answers questions about it. The page stays quick, whatever a
// site does.
import { Bindings } from './bindings.js';
import { answerFacts } from './answer-facts.js';
import { askedBy } from './asked-by.js';
import { callGraph, executionTree, functionKey, isStep, stackGroups } from './execution.js';
import { layoutOf } from './code-layout.js';
import { bodyFacts, factsOf } from './body-facts.js';
import { bodyOf } from './body-forms.js';
import { wholeUpload } from './whole-upload.js';
import { marksOf, sameText } from './code-marks.js';
import { fromFiles } from './files.js';
import { fileOfCall, partsOf, smallOf } from './file-parts.js';
import { Finder } from './finder.js';
import { filterOf } from './filter.js';
import { endsOf } from './frames.js';
import { setGiven } from './names.js';
import { partyOf } from './parties.js';
import { firstSites, fromKept } from './recordings.js';
import { unpackLater } from './platform.js';
import { Places } from './places.js';
import { valueOf as logged } from './console-lines.js';
import { Reader } from './reader.js';
import { waysOut } from './probes.js';
import { readInside } from './read-inside.js';
import { Runs } from './runs.js';
import { search, turns } from './search.js';
import { uploadOf as openedUpload } from './sent.js';
import { difference, jsonLines, slice } from './slice.js';
import { digestOf } from './whole-values.js';
import { placesFrom, SyncedSource } from './synced-source.js';
import { behindOf, routesOf } from './behind.js';
import { couldHide } from './blind-spots.js';
import { RequestFields, readField } from './request-fields.js';
import { surfacesOf } from './surfaces.js';
import { identityOf } from './identity.js';
import { differences, Variants } from './variants.js';

let reader;
let session;
let runs;
let fields;
let told = '';
let pages = '';
let counted = 0; // Of session.totals, how many the page has

// Only what a list needs. The reasons and callers of all events are twenty times as much as everything else together,
// so they are asked for when somebody looks at one item.
function brief(whole) {
  // Whose code or host it is, which only makes sense together with the site it is on.
  whole.party = partyOf(whole.kind === 'send' ? whole.url : whole.who?.url, session.pages.get(whole.page)?.url);
  if (whole.kind === 'take') whole.digest ??= digestOf(session, whole);
  const { sentHeaders, headers, why, stack, ...item } = whole;
  return item.kind === 'send' ? { ...item, ...answerFacts(whole) } : item;
}

let ended = false;
function tell({ state, items, more }) {
  // Nothing follows the last byte of a file, so what was waiting for more is decided now.
  if (state.file && !more && !ended) {
    ended = true;
    tell({ state, items: [...items, ...session.end()] });
    return;
  }
  for (let i = 0; i < items.length; i += 2000) postMessage({ items: items.slice(i, i + 2000).map(brief) });
  if (session.totals.length > counted) postMessage({ totals: session.totals.slice(counted) });
  counted = session.totals.length;
  const list = [...session.pages.values()];
  const text = JSON.stringify(list);
  if (text !== pages) postMessage({ pages: list });
  pages = text;
  const { read, behind } = reader;
  const { stepBytes } = session;
  const news = [
    read,
    behind,
    stepBytes,
    state.recording,
    state.temporary,
    state.front,
    state.rules,
    JSON.stringify([state.agents, state.claude, state.replay, state.settings, state.automatic, state.parts[0]?.number]),
  ].join(' ');
  if (news !== told)
    postMessage({ state: { ...state, read, behind, stepBytes, problems: session.problems.slice(0, 50) } });
  told = news;
}

// isPart: the bytes can end in the middle of a letter.
const text = (bytes, isPart = false) => {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: isPart });
  } catch {
    return null;
  }
};
const SHOWN = 200_000;
const DUMPED = 16384; // Of what is not text
const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
const shown = (bytes) => {
  const read = text(bytes.subarray(0, SHOWN), bytes.length > SHOWN) ?? undefined;
  return {
    size: bytes.length,
    text: read,
    hex: hex(bytes.subarray(0, DUMPED)),
    cut: bytes.length > (read === undefined ? DUMPED : SHOWN),
  };
};

// The events a view is about, with their stacks, which the page does not have.
const WORLD = /\bworld:/;
function chosen({ page, query = '', from = -Infinity, until = Infinity }) {
  const mine = session.items.filter((i) => !i.own && !i.veiled && (page === undefined || i.page === page));
  const start = mine.reduce((n, i) => Math.min(n, i.at), Infinity);
  const fits = filterOf(query);
  return mine.filter(
    (i) => i.at >= from && i.at <= until && (!i.world || WORLD.test(query)) && (!query || fits(i, start)),
  );
}
const variants = new Variants();
let searches = 0;
let looks = 0;
let finder; // { session, all }
const GRAPH = 160; // Functions that still make a picture
const sha256 = async (bytes) => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
// What was sent, as a digest, so that two requests with the same content are seen at once.
const digests = new Map();
async function uploadOf(id) {
  const { upload } = session.bodies.get(id) ?? {};
  if (!upload?.length || !globalThis.crypto?.subtle) return undefined;
  const known = digests.get(id);
  if (known?.size === upload.length) return known;
  const made = {
    size: upload.length,
    sha256: await sha256(upload),
    ...(session.items[id - 1].sentCut && { cut: true }),
  };
  digests.set(id, made);
  return made;
}
const withUploads = (groups) =>
  Promise.all(
    groups.map(async (g) => ({
      ...g,
      uploads: (await Promise.all(g.sends.map(async (id) => ({ id, ...(await uploadOf(id)) })))).filter(
        (u) => u.sha256,
      ),
    })),
  );

// What slice.js reads. The counter of the engine knows nothing of callers or hosts, so with a filter it has to stay
// out.
async function sliceSource(o) {
  const items = chosen({ ...o, from: undefined, until: undefined });
  const uploads = new Map();
  for (const { id, kind } of items) {
    const sent = kind === 'send' && (await uploadOf(id));
    if (sent) uploads.set(id, sent.sha256);
  }
  const totals = o.query ? [] : session.totals.filter((t) => !t.world && (o.page === undefined || t.page === o.page));
  return {
    items,
    totals,
    least: session.least,
    untold: session.untold,
    uploads,
    site: session.pages.get(o.page)?.url,
    zero: items.reduce((n, i) => Math.min(n, i.at), Infinity),
  };
}

const answers = {
  // One stretch of time, or what differs between two. Each is [from, to] as dates.
  async slice({ view, stretches, ...o }) {
    const source = await sliceSource(o);
    const { zero } = source;
    const [a, b] = stretches.map(([from, to]) =>
      slice(source, view, { from: from === undefined ? 0 : from - zero, to: to === undefined ? undefined : to - zero }),
    );
    return { text: jsonLines({ ...(b ? difference(a, b) : a), ...(o.query && { filter: o.query }) }) };
  },
  tree: (o) => executionTree(chosen(o), o),
  graph: (o) => callGraph(chosen(o), { ...o, most: GRAPH }),
  stacks: async (o) => withUploads(stackGroups(chosen(o), o)),
  // One function: who called it, what it called, and every stack it was on.
  async function({ key, ...o }) {
    const items = chosen(o).filter((i) => i.stack?.some((who) => functionKey(who) === key));
    const { nodes, edges } = callGraph(items);
    const byKey = new Map(nodes.map((n) => [n.key, n]));
    const side = (mine, other) =>
      edges
        .filter((e) => e[mine] === key)
        .map((e) => ({ ...byKey.get(e[other]), n: e.n, sites: e.sites }))
        .sort((a, b) => b.n - a.n);
    const own = items.filter((i) => isStep(i) && functionKey(i.stack[0]) === key).map((i) => i.id);
    return {
      node: byKey.get(key),
      callers: side('to', 'from'),
      callees: side('from', 'to'),
      own,
      ms: items.reduce((n, i) => n + (i.kind === 'run' ? i.ms : 0), 0),
    };
  },
  // Everything that was on a stack: the functions, and in how many events each script had a part.
  stacked(o) {
    const items = chosen(o).filter(isStep);
    const scripts = new Map();
    for (const { stack } of items)
      for (const id of new Set(stack.map((who) => who.script))) scripts.set(id, (scripts.get(id) ?? 0) + 1);
    return { functions: callGraph(items).nodes, scripts: [...scripts] };
  },
  // Everything a page did and all of its code. A newer question ends an older one.
  search({ text, exact, page, query = '', ...o }) {
    const mine = ++searches;
    const fits = filterOf(query);
    const scripts = session.scripts.filter(
      (s) => !s.world && !s.veiled && (!query || fits({ kind: 'code', url: s.url, who: { url: s.url, script: s.id } })),
    );
    const pause = turns(
      (done) => postMessage({ searched: done }),
      () => mine === searches,
    );
    return search(session, { text, exact, page, items: chosen({ page, query, ...o }), scripts }, pause);
  },
  // What was asked by surface, for the Fingerprint view.
  surfaces: async (question) => ({
    ...(await surfacesOf(session, chosen(question), question.page)),
    contradictions: identityOf(session, question.page).contradictions,
  }),
  // Fields from inside of the requests, for the columns a person made: { name: [[id, value]] }.
  async fields({ names, ...question }) {
    const items = chosen(question);
    const values = names.map(async (name) => [name, await fields.values(items, readField(name))]);
    return Object.fromEntries(await Promise.all(values));
  },
  // What the answers say about the servers, for the Overview.
  behind(question) {
    const items = chosen(question);
    return { behind: behindOf(items), routes: routesOf(items) };
  },
  // What the recording has not, which no filter changes. APIs with `text` in their name come first.
  blind: ({ page, text }) => ({ spots: couldHide(session, { page, text }) }),
  // The names the box that goes everywhere looks through.
  names({ text, page }) {
    const mine = ++looks;
    if (finder?.session !== session) finder = { session, all: new Finder(session) };
    return finder.all.find(text, {
      page,
      pause: turns(
        () => {},
        () => mine === looks,
      ),
    });
  },
  runs: () => runs.list(),
  // Ends what lets others have their turn: the search, and the reading of another recording.
  stop() {
    searches++;
    runs.stop();
  },
  loadRuns: ({ files, recording }) => runs.load({ files, recording }, (done) => postMessage({ searched: done })),
  compareRuns: ({ a, b, isOther, query }) => runs.compare({ a, b, isOther, query }),
  runRow: ({ n }) => runs.detail(n),
  firstSites: ({ recording }) => firstSites(recording),
  why: async ({ id }) => {
    const item = session.items[id - 1];
    return { why: (await askedBy(session, item)) ?? item.why, stack: item.stack };
  },
  // Everything the engine compiled for a page, without the texts. Brave's own scripts are not the site's.
  // `families` also says which of them are the same code compiled again.
  scripts: ({ page, families }) =>
    session.scripts
      .filter((s) => !s.world && !s.veiled && (!page || s.page === page))
      .map((s) => ({
        id: s.id,
        url: s.url,
        kind: s.failed ? 'failed' : s.kind,
        size: s.source?.length,
        at: s.at,
        maker: s.maker,
        line: s.line,
        column: s.column,
        inline: s.inline,
        party: partyOf(s.url, session.pages.get(page ?? s.page)?.url),
        ...(families && variants.of(s)),
      })),
  // What changes between scripts of one family, each with another text.
  differences({ ids }) {
    const texts = ids.map((id) => session.scripts[id].source);
    const places = new Places(texts[0], session.scripts[ids[0]]);
    const { rows, ...rest } = differences(texts);
    return { ...rest, rows: rows.map((r) => ({ ...r, ...places.placeOf(r.at) })) };
  },
  async script({ id }) {
    const { url, kind, source, line, column, at, maker, page } = session.scripts[id];
    const text = typeof source === 'string';
    const bytes = text ? new TextEncoder().encode(source) : source;
    const digest = bytes && globalThis.crypto?.subtle && new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    return {
      url,
      kind,
      line,
      column,
      at,
      maker,
      page,
      size: source?.length,
      sha256: digest && hex(digest),
      ...(!text && bytes && { hex: hex(bytes.subarray(0, DUMPED)) }),
    };
  },
  // Digests of the texts of all scripts from this number on, by which marks know them.
  async digests({ from }) {
    const bytesOf = (source) => (typeof source === 'string' ? new TextEncoder().encode(source) : source);
    const count = session.scripts.length;
    const list = session.scripts
      .slice(from)
      .filter((s) => s.source)
      .map(async (s) => [s.id, await sha256(bytesOf(s.source))]);
    return { count, digests: await Promise.all(list) };
  },
  // What a name in a script stands for, and where the things that somebody named stand. The last script stays parsed.
  binding: ({ id, at }) => bindingsOf(id).at(at) ?? null,
  places: ({ id, things }) => things.map((thing) => bindingsOf(id).placesOf(thing)),
  // The whole text of a script and how it is laid out.
  text({ id }) {
    const s = session.scripts[id];
    if (typeof s?.source !== 'string')
      throw new Error(s?.kind === 'wasm' ? 'WebAssembly: no text' : 'Source not recorded');
    return {
      id,
      url: s.url,
      text: s.source,
      line: s.line,
      column: s.column,
      copies: sameText(session.scripts, s).length,
      layout: layoutOf(s.source),
    };
  },
  // The source map that `c1 deobfuscate` wrote, with the readable code of one of these scripts in it.
  readable({ text }) {
    const places = placesFrom(text),
      script = session.scripts.find((s) => s.source === places.original);
    if (!script) throw new Error('No script of this recording has the text that this map was made of');
    readableOf.set(script.id, new SyncedSource(places));
    return {
      script: script.id,
      doc: {
        id: `readable ${script.id}`,
        url: '',
        text: places.readable,
        line: 0,
        column: 0,
        copies: 1,
        layout: layoutOf(places.readable),
      },
    };
  },
  // Where a character of one side stands on the other one.
  beside({ id, side, at }) {
    const synced = readableOf.get(id);
    return side === 'original' ? synced.besideOriginal(at) : synced.besideReadable(at);
  },
  marks: ({ id, ...o }) =>
    marksOf(
      chosen(o),
      new Map(sameText(session.scripts, session.scripts[id]).map((s) => [s.id, new Places(s.source, s)])),
    ),
  mark: ({ id }) => ({ mark: session.raws.get(id)?.mark }),
  // The values of a line of the console, as trees.
  logged({ id }) {
    const raw = session.raws.get(id);
    if (!raw?.places) return { error: 'The values had to make room for newer ones' };
    return { values: raw.args.map((value, n) => logged(value, raw.kinds[n])), places: raw.places };
  },
  // The browser writes the answer into the recording, so it comes a moment after the question.
  async looked({ id }) {
    for (let tries = 0; tries < 50 && !session.looked.has(id); tries++)
      await new Promise((r) => {
        setTimeout(r, 60);
      });
    return session.looked.get(id) ?? { error: 'no answer; the page goes on' };
  },
  flows: ({ id }) => session.flows(id),
  left: ({ page }) => session.left(page),
  ends: async ({ page }) => {
    const all = [...(await session.ends(page))].map(([api, list]) => [api, waysOut(session, list)]);
    return { ends: Object.fromEntries(all) };
  },
  visit: ({ page }) => session.visit(page),
  // One half of a request in a form to read it in. The readings in it take longer, so they are asked for on their own.
  async bodyOf({ id, half, as, wide, isMarked }) {
    const item = session.items[id - 1];
    const kept = session.bodies.get(id);
    if (!kept) return { error: 'Body no longer in memory' };
    const isSent = half === 'upload';
    const bytes = isSent
      ? await openedUpload(session, item)
      : kept.packed
        ? await unpackLater(kept.packed, kept.body)
        : kept.body;
    if (!bytes?.length) return { error: 'none' };
    const type = isSent ? '' : typeOf(item);
    const holds = isSent && isMarked ? await session.readingsIn(id) : [];
    if (!factsAbove.has(kept)) factsAbove.set(kept, {});
    const facts = (factsAbove.get(kept)[half] ??= bodyFacts(item, isSent, isSent ? kept.upload : bytes, sha256));
    return shownAs(bytes, { as, wide, type, holds }, await facts);
  },
  // The same for a file that a call got or gave, such as the picture of a canvas. Null when it is none.
  async fileOfCall({ id, as, wide }) {
    const { bytes, ...about } = fileOfCall(session.raws.get(id)) ?? {};
    return bytes?.length ? shownAs(bytes, { as, wide, type: about.type }, await factsOf(about, bytes, sha256)) : null;
  },
  // What stands in the row of a request: its answer as a small picture, and its format when that is another one.
  async small({ id }) {
    const kept = session.bodies.get(id);
    if (!kept?.body?.length) return null;
    const bytes = kept.packed ? await unpackLater(kept.packed, kept.body) : kept.body;
    return bytes && smallOf(bytes, typeOf(session.items[id - 1]));
  },
  upload: ({ id }) => wholeUpload(session, session.items[id - 1]),
  async body({ id }) {
    const { sentHeaders, headers } = session.items[id - 1];
    const kept = session.bodies.get(id);
    if (!kept) return { sentHeaders, headers };
    const body = kept.packed ? await unpackLater(kept.packed, kept.body) : kept.body;
    return {
      sentHeaders,
      headers,
      ...(kept.upload.length && { upload: shown(kept.upload) }),
      ...(kept.body.length && { body: body ? shown(body) : { size: kept.body.length, packed: kept.packed } }),
      ...(kept.messages && {
        messages: endsOf(kept.messages).map((m) => ({
          sent: m.sent,
          whole: m.whole,
          what: m.what,
          stream: m.stream,
          ...shown(m.bytes.subarray(0, 4000)),
          size: m.size ?? m.bytes.length,
        })),
      }),
    };
  },
};
const typeOf = (item) => item.headers?.find(([k]) => k.toLowerCase() === 'content-type')?.[1];
async function shownAs(bytes, how, facts) {
  const body = bodyOf(bytes, how);
  return { ...body, ...(body.file && (await partsOf(body.as, body.file, bytes))), facts };
}
const factsAbove = new WeakMap(); // What is kept of a request -> { upload, body }: what stands above each
let bound; // { id, bindings }
function bindingsOf(id) {
  if (bound?.id !== id) bound = { id, bindings: new Bindings(session.scripts[id].source) };
  return bound.bindings;
}

const readableOf = new Map(); // Script -> its readable form beside it
let marked = []; // Numbers of the events that have a mark
onmessage = async ({ data }) => {
  // The first message says what to read: files, or the session of this browser.
  if (data.begin) {
    const from = (data.files && fromFiles(data.files)) || (data.recording && fromKept(data.recording));
    reader = new Reader(from ? { ask: from } : {});
    session = reader.session;
    runs = new Runs(session);
    fields = new RequestFields(session);
    // Not awaited: it goes on for as long as the page is open.
    // The browser writes every 50 ms. Rows that come in one by one look quiet, and forty at once like a new page.
    reader.follow(tell, (trouble) => postMessage({ trouble }), ...(from ? [5000] : [400, 50]));
    return;
  }
  // The names somebody gave to functions, for the filter and for what is said of a function.
  if (data.given) {
    setGiven(data.given);
    return;
  }
  // Colour and text of the marks, for the filter.
  if (data.marked) {
    for (const id of marked) delete session.items[id - 1].marked;
    marked = data.marked.map(([id]) => id);
    for (const [id, words] of data.marked) session.items[id - 1].marked = words;
    return;
  }
  let answer;
  try {
    if (data.query) await readInside(session, fields, data.query);
    answer = await answers[data.ask](data);
  } catch (e) {
    answer = { error: e.message };
  }
  postMessage({ answer, to: data.to });
};
