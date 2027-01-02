import { cutOf } from './cut-values.js';
import { FOLDED, foldChain } from './fold-chain.js';
import { separate } from './comments.js';
import { callersOf } from './callers.js';
import { isOurs } from './cause.js';
import { allCallsIn, differentIn, failuresSaid } from './counts.js';
import { show } from './engine.js';
import { TOOK_AWAY, listenedFor } from './listeners.js';
import { answerOf, errorOf } from './names.js';
import { filesOf } from './opened.js';
import { recordAt } from './record-at.js';
import { REPEATED } from './repeated-steps.js';
import { HIDDEN } from './sites.js';
import { both, fromPage } from './untrusted.js';
import { DID, parted, readCall, saidOf } from './wasm.js';

const writer = (by) => (by === 'unknown' ? 'somebody not known' : `a ${by}`);

// Reads a saved live session back for an agent: short first, then one event at a time. Whatever is left out is counted.
export const place = (w) =>
  w?.isHidden
    ? HIDDEN
    : w
      ? `${w.fn ? `${w.fn} ` : ''}${w.url || '(no address)'}:${w.line ?? 0}:${w.column ?? 0}`
      : null;
const host = (u) => {
  try {
    return new URL(u).host || u.slice(0, 60);
  } catch {
    return String(u).slice(0, 60);
  }
};
const top = (list, n) =>
  list.length > n ? [...list.slice(0, n), both(`${list.length - n} more`, { more: `${list.length - n} more` })] : list;

// The readings of one group. An agent gets a few with their values, and the names of the others: that says more than
// their number and is shorter than all values.
const VALUES = 4;
const NAMES = 12;
function readingsOf(byName) {
  const rows = byName.map(([name, list]) => {
    const [first] = list;
    const { data, api } = about({ ...first, args: undefined, value: first.value?.slice(0, 80) });
    const later = list.length > 1 && list.length - 1;
    const value = first.value === undefined ? '' : ` = ${first.value.slice(0, 80)}`;
    const line = `${name}${value} (event ${first.event}${later ? ` and ${later} later` : ''})`;
    return { line, api, told: { api, data, event: first.event, ...(later && { later }) } };
  });
  const [shown, others] = [rows.slice(0, VALUES), rows.slice(VALUES)];
  const rest = others.length > 0 && { more: `${others.length} more`, others: others.slice(0, NAMES).map((r) => r.api) };
  const lines = rows.map((r) => r.line);
  return both(top(lines, 12), [...shown.map((r) => r.told), ...(rest ? [rest] : [])]);
}

const calledIt = (i) => (['uncaught', 'rejected'].includes(i.name) ? DEED[i.name] : `console.${i.name}`);
const DEED = { uncaught: 'an error nobody caught', rejected: 'a rejection nobody took care of' };
function wrote(i) {
  if (i.left) return i.value;
  const after = [
    i.count > 1 && `${i.count} times`,
    i.isPrevented && 'kept quiet by the page',
    i.isHandled && 'handled later',
  ];
  return [`${calledIt(i)}: ${i.value}`, ...after.filter(Boolean)].join(', ');
}
export function said(i) {
  if (i.kind === 'wasm') return saidOf(i);
  if (i.kind === 'console') return wrote(i);
  if (i.kind === 'agent') return `an agent ${i.name}${i.value ? `: ${i.value}` : ''}`;
  if (i.kind === 'pause')
    return `${i.over ? 'stood' : 'stands'} still at ${i.name}, because somebody asked for it (process ${i.pid})`;
  if (i.kind === 'run') return `ran ${i.count} ${i.count === 1 ? 'time' : 'times'}, ${i.ms.toFixed(1)} ms`;
  if (i.kind === 'take')
    return i.how?.startsWith('was')
      ? `${i.name} ${i.how}: ${i.value ?? '(value kept in the recording)'}`
      : i.how
        ? `${i.how} ${i.name}${i.args?.length ? `(${i.args.join(', ')})` : ''}${i.value !== undefined ? ` ${i.how === 'set' ? '' : '-> '}${i.value}` : ''}${i.count > 1 ? `, at least ${i.count} times` : ''}`
        : `read ${i.group}: ${i.name}`;
  if (i.kind === 'message')
    return i.how === 'sent'
      ? `sent a message with ${i.name}: ${i.value}`
      : `received a message from ${place(i.from.who) ?? i.from.url}: ${i.value}`;
  if (i.kind === 'send')
    return `${i.method} ${i.url} -> ${answerOf(i).told || 'no answer yet'}, sent ${i.sent ?? 0} bytes`;
  return `cookie ${i.name || '(no name)'} for ${i.domain} ${i.removes ? 'removed' : i.changed ? 'changed' : 'set'} by ${writer(i.by)}${i.count > 1 ? `, ${i.count} times` : ''}${i.refused ? `, refused${i.because ? `: ${i.because}` : ''}` : i.stored ? ', stored' : i.stored === false ? ', outcome not seen' : ''}`;
}
// For an agent: our words, and apart from them everything the page chose, such as names, addresses and values.
export const by = (w) =>
  both(
    place(w),
    w?.isHidden
      ? HIDDEN
      : w
        ? fromPage('script', {
            ...(w.fn && { fn: w.fn }),
            url: w.url || '(no address)',
            line: w.line ?? 0,
            column: w.column ?? 0,
          })
        : null,
  );
const aboutWasm = (i) => ({
  did: DID[i.how],
  module: i.module,
  function: i.function,
  count: i.count,
  total: i.total,
  ...(i.threw && { threw: true }),
  ...(i.cut && { note: 'There were more arguments or results than are kept' }),
  data: fromPage('value', {
    name: i.name,
    ...(i.args?.length && { arguments: i.args }),
    ...(i.value !== undefined && { value: i.value }),
    ...(i.memory && { memory: i.memory }),
  }),
});
/** One line of the console for an agent. */
export const aboutLine = (i) => ({
  did: calledIt(i),
  level: i.level,
  ...(i.left && { left_out: i.left, left_out_are: 'lines that came too fast, which were only counted' }),
  ...(i.count > 1 && { count: i.count }),
  ...(i.indent && { depth: i.indent }),
  ...(i.isPrevented && { note: 'A listener of the page kept it out of the console' }),
  ...(i.isHandled && { handled: true }),
  ...(!i.left && { data: fromPage('value', { value: i.value }) }),
});
const about = (i) => {
  if (i.kind === 'wasm') return aboutWasm(i);
  if (i.kind === 'console') return aboutLine(i);
  if (i.kind === 'agent')
    return {
      did: `an agent ${i.name}`,
      note: 'Not the site and not the person',
      ...(i.value && { data: fromPage('value', { value: i.value }) }),
    };
  if (i.kind === 'pause')
    return {
      did: i.over ? 'stood still' : 'stands still',
      api: i.name,
      process: i.pid,
      note: 'Somebody asked the page to stop here',
    };
  const did =
      i.kind === 'run'
        ? 'ran'
        : i.kind === 'message'
          ? i.how === 'sent'
            ? 'sent a message'
            : 'received a message'
          : i.kind === 'send'
            ? 'sent a request'
            : i.kind === 'store'
              ? `cookie ${i.removes ? 'removed' : i.changed ? 'changed' : 'set'}`
              : (i.how ?? 'read'),
    listens = i.kind === 'take' && listenedFor(i.name);
  const data =
    i.kind === 'message'
      ? { value: i.value }
      : i.kind === 'send'
        ? { url: i.url }
        : i.kind === 'store'
          ? { name: i.name, domain: i.domain }
          : i.kind === 'take'
            ? {
                ...(listens && { event: listens.event }),
                ...(i.args?.length && { arguments: i.args }),
                ...(i.value !== undefined && { value: i.value }),
              }
            : {};
  return {
    did,
    ...(i.kind === 'take' && { api: listens ? listens.what : i.name, group: i.group }),
    ...(i.kind === 'message' && {
      api: i.name,
      ...(i.how !== 'sent' && { from: by(i.from.who ?? { url: i.from.url }) }),
    }),
    ...(i.kind === 'send' && { method: i.method, status: i.status, error: errorOf(i)?.told, sent: i.sent ?? 0 }),
    ...(i.kind === 'store' && {
      by: i.by,
      ...((i.refused || i.stored !== undefined) && {
        outcome: i.refused ? 'refused' : i.stored ? 'stored' : 'not seen',
      }),
      ...(i.because && { refused_because: i.because }),
    }),
    ...(i.count > 1 && { count: i.count }),
    ...(i.ms !== undefined && { ms: Math.round(i.ms * 10) / 10 }),
    ...(Object.keys(data).length && { data: fromPage(i.kind === 'send' ? 'url' : 'value', data) }),
  };
};
export const line = (x, rest) =>
  both(
    { ...rest, what: said(x), who: place(x.who) },
    { ...rest, ...(({ ms, ...a }) => ({ ...a, ...(ms !== undefined && { length: ms }) }))(about(x)), who: by(x.who) },
  );
// Only sentences on this list are ours. The name of a function or an event in one is taken out, and any other sentence
// is the page's.
const API = String.raw`(?:new )?[A-Z]\w*(?:\.[\w$]+)*(?: constructor)?`,
  OUR_STEPS = new RegExp(
    `^(?:called from|${FOLDED}|${REPEATED}|sent by|a timer went off|a message arrived|the browser was idle|the HTML asked for it|the page was being read|the screen was about to redraw|the server redirected here|the script ran for the first time|the (?:page|worker) sent a message|set a (?:[\\d.]+ ms )?timer|a script sent a message with ${API}|a script used (?:document\\.cookie|CookieStore\\.\\w+)|a script (?:read|set|called|made|created|kept reading) ${API}|${API} was (?:answered|refused); a script had asked)$`,
  );
export const step = (w) => {
  if (w.gap) return { unknown: w.gap };
  const event = /^the "([^]*)" event fired$/.exec(w.what)?.[1],
    heard = /^(a script (?:added a listener|took away the handler)) for ([^]*)$/.exec(w.what),
    ran = w.who && w.what === `${w.who.fn} ran`;
  // The browser's own names for these, but console.createTask() lets a page add one.
  const task = /^the browser (called the page back|got to it) \(([^]*)\)$/.exec(w.what);
  const wasm = !ran && parted(w.what);
  const [what, data] = wasm
    ? [wasm.did, { name: wasm.name }]
    : task
      ? [`the browser ${task[1]}`, { for: task[2] }]
      : event !== undefined
        ? ['an event fired', { event }]
        : heard
          ? [heard[1], { event: heard[2] }]
          : ran
            ? ['this function ran']
            : isOurs(w.what) || OUR_STEPS.test(w.what)
              ? [w.what]
              : ['something else', { text: w.what }];
  return both(
    { what: w.what, who: place(w.who) },
    { what, ...(data && { data: fromPage('value', data) }), ...(w.who && { who: by(w.who) }) },
  );
};
const load = (r) => ({ event: r.id, ...JSON.parse(r.data) });
const all = (store, id) => store.all('SELECT id, data FROM events WHERE instance=? ORDER BY item', id).map(load);
const session = (store, id) => {
  const i = store.instance(id),
    config = JSON.parse(i.config ?? '{}');
  if (!config.live) throw new Error(`Instance ${id} is not a live session; use show`);
  return { i, pages: config.pages, started: Date.parse(i.started) };
};
// What an overview needs of a session. opened-answers.js makes the same from a recording that is not saved, such as the
// open browser.
const saved = (store, id) => {
  const { i, pages, started } = session(store, id);
  const made = store.all('SELECT kind, count(*) n FROM scripts WHERE instance=? GROUP BY kind', id);
  return {
    about: { id: i.id, complete: !!i.ended },
    pages,
    started,
    items: all(store, id),
    scripts: Object.fromEntries(made.map((m) => [m.kind, m.n])),
    gaps: store.gapsOf(id),
  };
};
const pageNumber = (pages, id) => {
  const n = pages.findIndex((p) => p.id === id);
  return n < 0 ? null : n + 1;
};

// Everything the page compiled, with who made the code that was made while running.
export function scripts(store, { id, kind, after = 0, limit = 50 }) {
  const { pages } = session(store, id),
    all = store.all('SELECT * FROM scripts WHERE instance=? ORDER BY id', id).filter((s) => !kind || s.kind === kind),
    list = all.filter((s) => s.id > after);
  return {
    total: all.length,
    scripts: list.slice(0, limit).map((s) => ({
      script: s.id,
      page: pageNumber(pages, s.target),
      kind: s.kind,
      url: s.url,
      size: store.get(s.hash).length,
      hash: s.hash,
      ...(s.stack && { made_by: by(JSON.parse(s.stack)[0]) }),
      ...(s.failed && { failed: 'syntax error; it never ran' }),
      ...(s.world && { extension: s.world }),
    })),
    ...(list.length > limit && { more: `after: ${list[limit - 1].id}` }),
  };
}

const SENSORS = [
  ['clipboard', /^listener for (copy|cut|paste)$/],
  ['scrolling', /scroll|wheel|page[XY]Offset/i],
  ['mouse', /mouse|click|contextmenu|drag|^listener for drop/i],
  ['pointer', /pointer/i],
  ['touch', /touch|gesture/i],
  ['keyboard', /key|input|composition/i],
  ['selection', /select/i],
  ['motion', /device|motion|orientation|acceleration/i],
  ['gamepad', /gamepad/i],
  ['focus', /focus|blur/i],
];
const sensorOf = ({ name }) => SENSORS.find(([, r]) => r.test(name))?.[0];
// The group of an event names most of them. Some listeners stand under "Page events" there, also in saved sessions.
const isOfVisitor = (x) =>
  x.how !== TOOK_AWAY && (x.group === 'Movement and input' || (x.group === 'Page events' && !!sensorOf(x)));
// What a page samples of its visitor's movements: what it listens for, which fields it reads, and which line does it.
export const sensors = (store, id) => sensorsOf(saved(store, id));
export function sensorsOf({ pages, items }, different = differentIn) {
  const of = items.filter((x) => x.kind === 'take' && !x.world && isOfVisitor(x));
  return {
    pages: [...Map.groupBy(of, (x) => pageNumber(pages, x.page) ?? x.site ?? null)].map(([page, list]) => ({
      page,
      ...(typeof page === 'number' && { url: pages[page - 1].url }),
      sensors: [...Map.groupBy(list, (x) => sensorOf(x) ?? 'any event')].map(([sensor, takes]) => {
        const reads = Map.groupBy(
          takes.filter((x) => !x.name.startsWith('listener for ')),
          (x) => x.name,
        );
        return {
          sensor,
          listens: [
            ...Map.groupBy(
              takes.filter((x) => x.name.startsWith('listener for ')),
              (x) => `${x.name.slice(13)}|${place(x.who)}`,
            ).values(),
          ].map(([x]) => ({ for: x.name.slice(13), by: by(x.who), event: x.event })),
          reads: [...reads]
            .map(([field, l]) => {
              const lines = new Map(),
                read = l.filter((x) => x.how !== 'kept reading'),
                total = Math.max(0, ...l.filter((x) => x.how === 'kept reading').map((x) => x.count));
              for (const [line, xs] of Map.groupBy(read, (x) => place(x.who))) lines.set(line, allCallsIn(xs));
              const seen = [...lines.values()].reduce((a, b) => a + b, 0);
              return {
                field,
                at_least: Math.max(seen, total),
                values: different(read),
                by: top(
                  [...lines]
                    .sort((a, b) => b[1] - a[1])
                    .map(([w, n]) => both(`${w} (${n})`, { count: n, who: fromPage('script', { where: w }) })),
                  5,
                ),
                event: l[0].event,
              };
            })
            .sort((a, b) => b.at_least - a.at_least),
        };
      }),
    })),
    note: 'Counts are lower bounds. Reading a field does not prove it is sent anywhere.',
  };
}

function locate(store, instance, w) {
  // Without our recorder there is an address but no script number. An address with several scripts is not guessed at.
  const found = w.script
    ? store.all('SELECT * FROM scripts WHERE id=?', w.script)
    : w.url
      ? store
          .all('SELECT * FROM scripts WHERE instance=? AND url=? AND world IS NULL', instance, w.url)
          .filter((s) => s.kind !== 'wasm' && offsetOf(store.get(s.hash).toString('utf8'), w, s) !== null)
      : [];
  if (found.length !== 1)
    throw new Error(
      found.length
        ? `${found.length} scripts at the same address fit this place; see scripts`
        : 'The code at this place was not recorded',
    );
  const [s] = found,
    text = store.get(s.hash).toString('utf8'),
    at = s.kind === 'wasm' ? null : offsetOf(text, w, s);
  if (at === null && s.kind !== 'wasm') throw new Error(`Script ${s.id} has no line ${w.line}, column ${w.column}`);
  return { s, text, at };
}

// The comments that touch a part of the code. A long one is cut; `raw` shows it whole.
export const inPart = (comments, from, to, most = 50) => {
  const c = comments.filter((c) => c.offset < to && c.offset + c.text.length > from);
  return c.length
    ? {
        comments: {
          total: c.length,
          items: c.slice(0, most).map((c) =>
            fromPage('comment', {
              offset: c.offset,
              text: c.text.length > 1000 ? `${c.text.slice(0, 1000)}...` : c.text,
            }),
          ),
        },
      }
    : {};
};

// The code at the place an event came from. `caller` 1 is the function itself, 2 the one that called it, and so on.
// With `apart`, the words of comments are taken out of the code and listed beside it.
export function source(store, { event, caller = 1, around = 400 }, apart = false) {
  const r = store.all('SELECT instance, data FROM events WHERE id=?', event)[0];
  if (!r) throw new Error(`No event ${event}`);
  const callers = callersOf(JSON.parse(r.data)),
    w = callers[caller - 1];
  if (!w) throw new Error(`Event ${event} has ${callers.length} known callers`);
  const { s, text, at } = locate(store, r.instance, w);
  return sourceAt({ event, w, s, text, at }, around, apart);
}
export function sourceAt({ event, w, s, text, at }, around = 400, apart = false) {
  if (s.kind === 'wasm')
    return {
      event,
      script: s.id,
      where: by(w),
      note: 'WASM: the column is a byte offset in the module; read it with body',
      hash: s.hash,
    };
  const from = Math.max(0, at - around),
    to = Math.min(text.length, at + around),
    { code, comments } = apart ? separate(text) : { code: text, comments: [] };
  return {
    event,
    script: s.id,
    where: by(w),
    size: text.length,
    ...(w.range && { function: { name: w.fn || '(no name)', from: w.range[0], to: w.range[1] } }),
    offset: from,
    before: code.slice(from, at),
    here: code.slice(at, to),
    ...inPart(comments, from, to),
    hash: s.hash,
  };
}

// For the screen: the function an item came from, in five pieces: text before it, the function up to the place, the
// place, the rest, text after.
export function codeOf(store, instance, item, n = 0, { most = 3000, around = 200 } = {}) {
  const w = item && callersOf(item)[n];
  if (!w) throw new Error('No such place');
  const { s, text, at } = locate(store, instance, w);
  if (s.kind === 'wasm') throw new Error('This is WASM; there is no text to show');
  const known = w.range && w.range[0] <= at && at <= w.range[1],
    [start, end] = known ? w.range : [Math.max(0, at - around), Math.min(text.length, at + around)];
  const from = Math.max(start, at - most),
    to = Math.min(end, at + most),
    here = at + (/^[\w$]+/.exec(text.slice(at, at + 200))?.[0].length ?? 1);
  return {
    script: s.id,
    where: place(w),
    fn: w.fn ?? '',
    exact: !!known,
    recorded: w.script !== undefined,
    long: end - start,
    cut: [from - start, end - to],
    size: text.length,
    pieces: [
      known && from === start ? text.slice(Math.max(0, start - around), start) : '',
      text.slice(from, at),
      text.slice(at, Math.min(here, to)),
      text.slice(Math.min(here, to), to),
      known && to === end ? text.slice(end, end + around) : '',
    ],
  };
}
// Positions count from the start of the file the script sits in, which for a script inside HTML is the page.
export function offsetOf(text, { line, column }, { line: skip = 0, col = 0 } = {}) {
  let n = line - 1 - skip,
    start = 0;
  if (n < 0) return null;
  const at = column - 1 - (n ? 0 : col),
    end = /\r\n|[\n\r\u2028\u2029]/g;
  for (; n > 0; n--) {
    if (!end.exec(text)) return null;
    start = end.lastIndex;
  }
  return at >= 0 && start + at <= text.length ? start + at : null;
}

export const overview = (store, id) => overviewOf(saved(store, id));
export function overviewOf({ about: which, pages, started, items: everything, scripts: made, gaps }) {
  const items = everything.filter((x) => !x.world),
    added = everything.filter((x) => x.world),
    end = Math.max(started, ...items.map((x) => x.at));
  const byPage = Map.groupBy(items, (x) => pageNumber(pages, x.page) ?? x.site ?? null),
    sites = [...byPage.keys()].filter((k) => typeof k === 'string');
  const describe = (list) => {
    const of = (k) => list.filter((x) => x.kind === k),
      scripts = new Map(),
      hosts = new Map(),
      takes = {};
    for (const r of of('run')) {
      const k = place(r.who),
        s = scripts.get(k) ?? { what: r.who, times: 0, ms: 0, event: r.event };
      s.times += r.count;
      s.ms += r.ms;
      scripts.set(k, s);
    }
    for (const s of of('send')) {
      const k = host(s.url),
        h = hosts.get(k) ?? { host: k, requests: 0, sent: 0, received: 0, event: s.event, all: [] };
      h.requests++;
      h.sent += s.sent ?? 0;
      h.received += s.received ?? 0;
      h.all.push(s);
      hosts.set(k, h);
    }
    for (const t of of('take'))
      ((takes[t.group] ??= new Map()).get(t.name) ?? takes[t.group].set(t.name, []).get(t.name)).push(t);
    return {
      runs: top(
        [...scripts.values()]
          .sort((a, b) => b.ms - a.ms)
          .map(({ what, ...s }) => {
            const n = { ...s, ms: Math.round(s.ms * 10) / 10 };
            return both({ what: place(what), ...n }, { who: by(what), ...n });
          }),
        8,
      ),
      takes: Object.fromEntries(Object.entries(takes).map(([group, byName]) => [group, readingsOf([...byName])])),
      sends: top(
        [...hosts.values()]
          .sort((a, b) => b.sent - a.sent || b.requests - a.requests)
          .map(({ all, ...h }) => ({ ...h, failed: 0, ...failuresSaid(all, 'failed') })),
        12,
      ),
      messages: top(
        [
          ...Map.groupBy(of('message'), (m) =>
            m.how === 'sent'
              ? `sent by ${place(m.who)}`
              : `received in ${m.worker ?? m.url} from ${place(m.from.who) ?? m.from.url}`,
          ),
        ].map(([k, l]) =>
          both(`${l.length} ${k} (event ${l[0].event})`, {
            count: l.length,
            did: l[0].how === 'sent' ? 'sent' : 'received',
            who: l[0].how === 'sent' ? by(l[0].who) : by(l[0].from.who ?? { url: l[0].from.url }),
            event: l[0].event,
          }),
        ),
        12,
      ),
      stores: top(
        [...Map.groupBy(of('store'), (c) => `${c.name}|${c.by}|${place(c.who)}`).values()].map(([c, ...more]) =>
          both(
            `${c.name} by ${writer(c.by)}${c.who ? `, ${place(c.who)}` : ''} (event ${c.event}${more.length ? ` and ${more.length} later` : ''})`,
            {
              data: fromPage('value', { name: c.name }),
              by: c.by,
              ...(c.who && { who: by(c.who) }),
              event: c.event,
              ...(more.length && { later: more.length }),
            },
          ),
        ),
        12,
      ),
      // Totals only grow, so the last event of a function has the right one.
      ...(of('wasm').length && {
        wasm_calls: top(
          [...Map.groupBy(of('wasm'), (c) => `${c.mark?.slice(0, 2)}|${c.module}|${c.function}|${c.how}`).values()]
            .map((l) => ({ first: l[0], total: Math.max(...l.map((c) => c.total)), later: l.length - 1 }))
            .sort((a, b) => b.total - a.total)
            .map(({ first: c, total, later }) =>
              both(
                `${DID[c.how]}: ${c.name}, ${total} ${total === 1 ? 'time' : 'times'} (event ${c.event}${later ? ` and ${later} later` : ''})`,
                {
                  did: DID[c.how],
                  module: c.module,
                  function: c.function,
                  total,
                  data: fromPage('value', { name: c.name }),
                  event: c.event,
                  ...(later && { later }),
                },
              ),
            ),
          12,
        ),
      }),
    };
  };
  return {
    ...which,
    seconds: Math.round((end - started) / 100) / 10,
    events: everything.length,
    scripts: made,
    pages: pages.map((p, n) => ({ page: n + 1, url: p.url, title: p.title, ...describe(byPage.get(n + 1) ?? []) })),
    ...(sites.length && {
      site_workers: sites.map((site) => ({
        site,
        note: 'service or shared workers, which serve the whole site',
        ...describe(byPage.get(site)),
      })),
    }),
    ...(byPage.has(null) && { unknown_page: describe(byPage.get(null)) }),
    ...(added.length && {
      not_the_page: {
        note: 'code Brave or an extension ran on these pages',
        by: [...new Set(added.map((x) => x.world))],
        ...describe(added),
      },
    }),
    gaps,
    next: 'events(id, kind, text) lists single events; why(event) explains one; value(event) reads a long value in full; source(event) shows the code; scripts(id) lists all code; page(id) reads the text of a page.',
  };
}

export const events = (store, { id, ...o }) => eventsOf(saved(store, id), o);
// A recording holds the events as they were written, and each process writes in pieces. Numbers stay as they are.
const isBehind = (a, b) => a.at - b.at || a.event - b.event;
const byTime = (items) =>
  items.every((x, n) => !n || isBehind(items[n - 1], x) <= 0) ? items : items.toSorted(isBehind);

// While a browser still writes (`isLive`), an event can arrive after a later one was told. Going on by number misses
// none, so only each answer is put in order.
export function eventsOf({ pages, started, items, isLive }, { kind, text, page, after = 0, limit = 50 }) {
  const low = text?.toLowerCase();
  const fits = (x) =>
    (!kind || x.kind === kind) &&
    (!page || pageNumber(pages, x.page) === page) &&
    (!low || `${said(x)} ${place(x.who)} ${x.worker ?? ''}`.toLowerCase().includes(low));
  const ordered = isLive ? items : byTime(items);
  const last = isLive || !after ? -1 : ordered.findIndex((x) => x.event === after);
  const all = ordered.filter(fits);
  const rest = last < 0 ? all.filter((x) => x.event > after) : ordered.slice(last + 1).filter(fits);
  const shown = rest.slice(0, limit);
  return {
    total: all.length,
    events: byTime(shown).map((x) =>
      line(x, {
        event: x.event,
        ms: x.at - started,
        page: pageNumber(pages, x.page),
        ...(x.worker && { worker: x.worker }),
        ...(x.world && { extension: x.world }),
      }),
    ),
    ...(rest.length > limit && { more: `after: ${shown.at(-1).event}` }),
  };
}

// The chain runs from the event back to what started it. A gap is a place where the recording does not know.
export function why(store, id, secret = (v) => v) {
  const r = store.all('SELECT id, instance, data FROM events WHERE id=?', id)[0];
  if (!r) throw new Error(`No event ${id}`);
  return whyOf(load(r), { instance: r.instance, ...session(store, r.instance) }, secret);
}
export function whyOf(x, { instance, pages, started }, secret) {
  return line(x, {
    ...{ event: x.event, instance, ms: x.at - started, page: pageNumber(pages, x.page), process: x.pid ?? null },
    ...(x.worker && { worker: x.worker }),
    ...(x.stack && { stack: x.stack.map(by) }),
    ...(x.site && { site: x.site }),
    ...(x.request && { request: x.request }),
    ...(x.vars && { variables: fromPage('value', { functions: x.vars }) }),
    ...(x.body && { body: secret(x.body) }),
    because: foldChain(x.stack, x.why).map(step),
  });
}

const isPrivate = (x) => x.kind === 'store' || x.group === 'Storage';
// The exact value from the C++ recording. The short text in an event is only its beginning.
export function value(store, { event, argument, offset = 0, length = 8000 }, secret) {
  const r = store.all('SELECT id, instance, data FROM events WHERE id=?', event)[0];
  if (!r) throw new Error(`No event ${event}`);
  const x = load(r),
    files = filesOf(store, r.instance);
  if (!x.mark)
    throw new Error(`Event ${event} has no recorded value: only reads and script cookies seen by the C++ recorder do`);
  if (!files.length)
    throw new Error(`The recording of instance ${r.instance} is not there; it is saved when the session ends`);
  const f = recordAt(files, x.mark)?.fields;
  if (!f) throw new Error(`Event ${event} was not found in the recording`);
  return valueOf({ event, x, f }, { argument, offset, length }, secret);
}
// `f` holds what the recorder wrote down: value, valueKind and arguments.
export function valueOf({ event, x, f }, { argument, offset = 0, length = 8000 }, secret) {
  if (x.kind === 'wasm') {
    const { name, module, args, value: result, threw, memory } = readCall(f);
    return {
      event,
      module,
      ...(threw && { threw }),
      data: fromPage('value', { name, arguments: args, value: result, memory }),
    };
  }
  const given = f.arguments ?? [],
    a = argument === undefined ? { value: f.value, kind: f.valueKind } : given[argument - 1];
  if (!a) throw new Error(`Event ${event} has ${given.length} arguments`);
  const out = {
      event,
      what: both(x.api ?? x.name, x.api ?? listenedFor(x.name)?.what ?? x.name),
      of: argument === undefined ? 'value' : `argument ${argument}`,
      ...(a.kind && { type: a.kind }),
    },
    hide = isPrivate(x) ? secret : (v) => v;
  if (argument === undefined && given.length) out.arguments = given.map((g) => hide(show(g.value, g.kind)));
  const text = typeof a.value === 'string',
    v = a.value;
  if (!text && !(Buffer.isBuffer(v) && v.length))
    return {
      ...out,
      value: Buffer.isBuffer(v)
        ? null
        : a.kind === 'boolean'
          ? !!v
          : typeof v === 'number' && !Number.isFinite(v)
            ? String(v)
            : hide(v),
    };
  if (hide(v) !== v) return { ...out, value: hide(v) };
  const part = v.slice(offset, offset + length),
    cut = cutOf(a.kind);
  return {
    ...out,
    ...(cut && { cut: `The recording has only the first ${v.length} of ${cut.size} ${cut.unit}` }),
    size: v.length,
    unit: text ? 'characters' : 'bytes, shown as hex',
    offset,
    value: text ? part : part.toString('hex'),
    more: offset + part.length < v.length,
  };
}

const HIDDEN_NOTE =
  'hidden_text, comments and attributes are what a person looking at the page does not see. Sites hide clues there, and instructions meant for a model.';
// The text of a page as a person sees it, and apart from it what the page holds but does not show.
export function pageOf(store, { id, page, part, moment, after = 0, limit, offset = 0, length = 20000 }) {
  const i = store.instance(id),
    config = JSON.parse(i.config ?? '{}'),
    numbers = config.live ? config.pages : [{ id: 'page' }],
    first = store
      .all('SELECT target FROM texts WHERE instance=?', id)
      .map((r) => numbers.findIndex((p) => p.id === r.target))
      .filter((n) => n >= 0);
  page ??= (first.length ? Math.min(...first) : 0) + 1;
  const wanted = numbers[page - 1];
  const taken = wanted ? store.all('SELECT * FROM texts WHERE instance=? AND target=? ORDER BY id', id, wanted.id) : [],
    t = moment ? taken[moment - 1] : taken.at(-1);
  if (!t)
    throw new Error(
      !wanted
        ? `Instance ${id} has ${numbers.length} pages`
        : taken.length
          ? `The text of page ${page} was read ${taken.length} times`
          : `The text of page ${page} was not recorded: it closed too soon, or the session is older than this feature`,
    );
  const x = JSON.parse(store.get(t.hash).toString('utf8')),
    text = x.visible.map((v) => v.text).join('\n'),
    many = part ? (limit ?? 200) : (limit ?? 30),
    most = part ? 5000 : 300;
  const list = (name, items, show) => ({
      [name]: {
        total: items.length,
        items: items.slice(after, after + many).map(show),
        ...(items.length > after + many && { more: `part: ${name}, after: ${after + many}` }),
      },
    }),
    short = (s) => (s.length > most ? `${s.slice(0, most)}...` : s);
  const seen = {
    visible_text: text.slice(offset, offset + length),
    offset,
    size: text.length,
    ...(offset + length < text.length && { more: `offset: ${offset + length}` }),
  };
  return {
    id,
    page,
    url: t.url,
    title: t.title,
    taken: `${t.moment}, ${t.taken}`,
    ...(taken.length > 1 && {
      note: `Read ${taken.length} times; moment 1 is the first, and without moment you get the last`,
    }),
    ...((!part || part === 'visible_text') && seen),
    ...((!part || part === 'hidden_text') &&
      list('hidden_text', x.hidden, (h) => ({
        why: h.why,
        data: fromPage('hidden', { at: h.at, text: short(h.text) }),
      }))),
    ...((!part || part === 'comments') &&
      list('comments', x.comments, (c) => fromPage('comment', { text: short(c.text) }))),
    ...((!part || part === 'attributes') &&
      list('attributes', x.attributes, (a) => fromPage('attribute', { on: a.on, name: a.name, text: short(a.text) }))),
    ...(!part && {
      frames: x.frames.slice(1, 20).map((f) => ({ url: f.url, ...(f.why && { why: f.why }) })),
      invisible_characters: x.invisible_characters,
      ...(x.left_out && { cut: `${x.left_out} more pieces were not kept` }),
      about: HIDDEN_NOTE,
    }),
  };
}
