import fs from 'node:fs';
import path from 'node:path';
import { recordAt, show } from './engine.js';

// Reads a saved live session back for an agent: short first, then one event at a time. Whatever is left out is counted.
const place = w => w ? `${w.fn ? `${w.fn} ` : ''}${w.url || '(no address)'}:${w.line ?? 0}:${w.column ?? 0}` : null;
const host = u => { try { return new URL(u).host || u.slice(0, 60); } catch { return String(u).slice(0, 60); } };
const top = (list, n) => list.length > n ? [...list.slice(0, n), `${list.length - n} more`] : list;

export function said(i) {
  if (i.kind === 'run') return `ran ${i.count} ${i.count === 1 ? 'time' : 'times'}, ${i.ms.toFixed(1)} ms`;
  if (i.kind === 'take') return i.how?.startsWith('was') ? `${i.name} ${i.how}: ${i.value ?? '(value kept in the recording)'}` : i.how ? `${i.how} ${i.name}${i.args?.length ? `(${i.args.join(', ')})` : ''}${i.value !== undefined ? ` ${i.how === 'set' ? '' : '-> '}${i.value}` : ''}${i.count > 1 ? `, at least ${i.count} times` : ''}` : `read ${i.group}: ${i.name}`;
  if (i.kind === 'message') return i.how === 'sent' ? `sent a message with ${i.name}: ${i.value}` : `received a message from ${place(i.from.who) ?? i.from.url}: ${i.value}`;
  if (i.kind === 'send') return `${i.method} ${i.url} -> ${i.error ?? i.status ?? 'no answer yet'}, sent ${i.sent ?? 0} bytes`;
  return `cookie ${i.name || '(no name)'} for ${i.domain} ${i.removes ? 'removed' : i.changed ? 'changed' : 'set'} by a ${i.by}${i.count > 1 ? `, ${i.count} times` : ''}${i.refused ? ', refused' : ''}`;
}
const load = r => ({ event: r.id, ...JSON.parse(r.data) });
const all = (store, id) => store.all('SELECT id, data FROM events WHERE instance=? ORDER BY item', id).map(load);
const session = (store, id) => {
  const i = store.instance(id), config = JSON.parse(i.config ?? '{}');
  if (!config.live) throw new Error(`Instance ${id} is not a live session; use show`);
  return { i, pages: config.pages, started: Date.parse(i.started) };
};
const pageNumber = (pages, id) => { const n = pages.findIndex(p => p.id === id); return n < 0 ? null : n + 1; };

// Everything the page compiled, with who made the code that was made while running.
export function scripts(store, { id, kind, after = 0, limit = 50 }) {
  const { pages } = session(store, id), list = store.all('SELECT * FROM scripts WHERE instance=? AND id>? ORDER BY id', id, after).filter(s => !kind || s.kind === kind);
  return { total: list.length, scripts: list.slice(0, limit).map(s => ({ script: s.id, page: pageNumber(pages, s.target), kind: s.kind, url: s.url, size: store.get(s.hash).length, hash: s.hash, ...(s.stack && { made_by: place(JSON.parse(s.stack)[0]) }), ...(s.failed && { failed: 'syntax error; it never ran' }), ...(s.world && { extension: s.world }) })), ...(list.length > limit && { more: `after: ${list[limit - 1].id}` }) };
}

const SENSORS = [['mouse', /mouse|click|contextmenu|drag/i], ['pointer', /pointer/i], ['touch', /touch/i], ['keyboard', /key|input/i], ['scrolling', /scroll|wheel|page[XY]Offset/i], ['motion', /device|motion|orientation|acceleration/i], ['gamepad', /gamepad/i], ['focus', /focus|blur/i]];
// What a page samples of its visitor's movements: what it listens for, which fields it reads, and which line does it.
export function sensors(store, id) {
  const { pages } = session(store, id), of = all(store, id).filter(x => x.kind === 'take' && x.group === 'Movement and input' && !x.world);
  return {
    pages: [...Map.groupBy(of, x => pageNumber(pages, x.page) ?? x.site ?? null)].map(([page, list]) => ({
      page, ...(typeof page === 'number' && { url: pages[page - 1].url }),
      sensors: [...Map.groupBy(list, x => SENSORS.find(([, r]) => r.test(x.name))?.[0] ?? 'any event')].map(([sensor, takes]) => {
        const reads = Map.groupBy(takes.filter(x => !x.name.startsWith('listener for ')), x => x.name);
        return {
          sensor,
          listens: [...Map.groupBy(takes.filter(x => x.name.startsWith('listener for ')), x => `${x.name.slice(13)}|${place(x.who)}`).values()].map(([x]) => ({ for: x.name.slice(13), by: place(x.who), event: x.event })),
          reads: [...reads].map(([field, l]) => {
            // Counts grow while the same line keeps getting the same value, so only the last one of each counts.
            const last = new Map(), lines = new Map(); let total = 0;
            for (const x of l) if (x.how === 'kept reading') total = Math.max(total, x.count); else last.set(`${x.mark?.slice(0, 2)}|${place(x.who)}|${x.value}`, x);
            for (const x of last.values()) lines.set(place(x.who), (lines.get(place(x.who)) ?? 0) + x.count);
            const seen = [...lines.values()].reduce((a, b) => a + b, 0);
            return { field, at_least: Math.max(seen, total), values: new Set([...last.values()].map(x => x.value)).size, by: top([...lines].sort((a, b) => b[1] - a[1]).map(([w, n]) => `${w} (${n})`), 5), event: l[0].event };
          }).sort((a, b) => b.at_least - a.at_least),
        };
      }),
    })),
    note: 'Counts are lower bounds. Reading a field does not prove it is sent anywhere.',
  };
}

// Everybody who was on the stack, the function itself first.
export const callersOf = x => (x.stack?.length ? x.stack : [x.who, ...(x.why ?? []).filter(y => y.what === 'called from').map(y => y.who)]).filter(Boolean);
function locate(store, instance, w) {
  // Without our recorder there is an address but no script number. An address with several scripts is not guessed at.
  const found = w.script ? store.all('SELECT * FROM scripts WHERE id=?', w.script) : w.url ? store.all('SELECT * FROM scripts WHERE instance=? AND url=? AND world IS NULL', instance, w.url).filter(s => s.kind !== 'wasm' && offsetOf(store.get(s.hash).toString('utf8'), w, s) !== null) : [];
  if (found.length !== 1) throw new Error(found.length ? `${found.length} scripts at ${w.url} fit this place; see scripts` : 'The code at this place was not recorded');
  const [s] = found, text = store.get(s.hash).toString('utf8'), at = s.kind === 'wasm' ? null : offsetOf(text, w, s);
  if (at === null && s.kind !== 'wasm') throw new Error(`Script ${s.id} has no line ${w.line}, column ${w.column}`);
  return { s, text, at };
}

// The code at the place an event came from. `caller` 1 is the function itself, 2 the one that called it, and so on.
export function source(store, { event, caller = 1, around = 400 }) {
  const r = store.all('SELECT instance, data FROM events WHERE id=?', event)[0];
  if (!r) throw new Error(`No event ${event}`);
  const callers = callersOf(JSON.parse(r.data)), w = callers[caller - 1];
  if (!w) throw new Error(`Event ${event} has ${callers.length} known callers`);
  const { s, text, at } = locate(store, r.instance, w);
  if (s.kind === 'wasm') return { event, script: s.id, where: place(w), note: 'WASM: the column is a byte offset in the module; read it with body', hash: s.hash };
  const from = Math.max(0, at - around), to = Math.min(text.length, at + around);
  return { event, script: s.id, where: place(w), size: text.length, ...(w.range && { function: { name: w.fn || '(no name)', from: w.range[0], to: w.range[1] } }), offset: from, before: text.slice(from, at), here: text.slice(at, to), hash: s.hash };
}

// For the screen: the function an item came from, in five pieces: text before it, the function up to the place, the place, the rest, text after.
export function codeOf(store, instance, item, n = 0, { most = 3000, around = 200 } = {}) {
  const w = item && callersOf(item)[n]; if (!w) throw new Error('No such place');
  const { s, text, at } = locate(store, instance, w); if (s.kind === 'wasm') throw new Error('This is WASM; there is no text to show');
  const known = w.range && w.range[0] <= at && at <= w.range[1], [start, end] = known ? w.range : [Math.max(0, at - around), Math.min(text.length, at + around)];
  const from = Math.max(start, at - most), to = Math.min(end, at + most), here = at + (/^[\w$]+/.exec(text.slice(at, at + 200))?.[0].length ?? 1);
  return { script: s.id, where: place(w), fn: w.fn ?? '', exact: !!known, recorded: w.script !== undefined, long: end - start, cut: [from - start, end - to], size: text.length,
    pieces: [known && from === start ? text.slice(Math.max(0, start - around), start) : '', text.slice(from, at), text.slice(at, Math.min(here, to)), text.slice(Math.min(here, to), to), known && to === end ? text.slice(end, end + around) : ''] };
}
// Positions count from the start of the file the script sits in, which for a script inside HTML is the page.
export function offsetOf(text, { line, column }, { line: skip = 0, col = 0 } = {}) {
  let n = line - 1 - skip, start = 0;
  if (n < 0) return null;
  const at = column - 1 - (n ? 0 : col), end = /\r\n|[\n\r\u2028\u2029]/g;
  for (; n > 0; n--) { if (!end.exec(text)) return null; start = end.lastIndex; }
  return at >= 0 && start + at <= text.length ? start + at : null;
}

export function overview(store, id) {
  const { i, pages, started } = session(store, id), everything = all(store, id), items = everything.filter(x => !x.world), added = everything.filter(x => x.world), end = Math.max(started, ...items.map(x => x.at));
  const byPage = Map.groupBy(items, x => pageNumber(pages, x.page) ?? x.site ?? null), sites = [...byPage.keys()].filter(k => typeof k === 'string');
  const made = store.all('SELECT kind, count(*) n FROM scripts WHERE instance=? GROUP BY kind', id);
  const describe = list => {
    const of = k => list.filter(x => x.kind === k), scripts = new Map(), hosts = new Map(), takes = {};
    for (const r of of('run')) { const k = place(r.who), s = scripts.get(k) ?? { what: k, times: 0, ms: 0, event: r.event }; s.times += r.count; s.ms += r.ms; scripts.set(k, s); }
    for (const s of of('send')) { const k = host(s.url), h = hosts.get(k) ?? { host: k, requests: 0, sent: 0, received: 0, failed: 0, event: s.event }; h.requests++; h.sent += s.sent ?? 0; h.received += s.received ?? 0; if (s.error) h.failed++; hosts.set(k, h); }
    for (const t of of('take')) ((takes[t.group] ??= new Map()).get(t.name) ?? takes[t.group].set(t.name, []).get(t.name)).push(t);
    return {
      runs: top([...scripts.values()].sort((a, b) => b.ms - a.ms).map(s => ({ ...s, ms: Math.round(s.ms * 10) / 10 })), 8),
      takes: Object.fromEntries(Object.entries(takes).map(([k, v]) => [k, top([...v].map(([name, l]) => `${name}${l[0].value !== undefined ? ` = ${l[0].value.slice(0, 80)}` : ''} (event ${l[0].event}${l.length > 1 ? ` and ${l.length - 1} later` : ''})`), 12)])),
      sends: top([...hosts.values()].sort((a, b) => b.sent - a.sent || b.requests - a.requests), 12),
      messages: top([...Map.groupBy(of('message'), m => m.how === 'sent' ? `sent by ${place(m.who)}` : `received in ${m.worker ?? m.url} from ${place(m.from.who) ?? m.from.url}`)].map(([k, l]) => `${l.length} ${k} (event ${l[0].event})`), 12),
      stores: top([...Map.groupBy(of('store'), c => `${c.name}|${c.by}|${place(c.who)}`).values()].map(([c, ...more]) => `${c.name} by a ${c.by}${c.who ? `, ${place(c.who)}` : ''} (event ${c.event}${more.length ? ` and ${more.length} later` : ''})`), 12),
    };
  };
  return {
    id: i.id, complete: !!i.ended, seconds: Math.round((end - started) / 100) / 10, events: everything.length, scripts: Object.fromEntries(made.map(m => [m.kind, m.n])),
    pages: pages.map((p, n) => ({ page: n + 1, url: p.url, title: p.title, ...describe(byPage.get(n + 1) ?? []) })),
    ...(sites.length && { site_workers: sites.map(site => ({ site, note: 'service or shared workers, which serve the whole site', ...describe(byPage.get(site)) })) }),
    ...(byPage.has(null) && { unknown_page: describe(byPage.get(null)) }),
    ...(added.length && { not_the_page: { note: 'code Brave or an extension ran on these pages', by: [...new Set(added.map(x => x.world))], ...describe(added) } }),
    gaps: store.all('SELECT what, detail FROM gaps WHERE instance=?', id),
    next: 'events(id, kind, text) lists single events; why(event) explains one; value(event) reads a long value in full; source(event) shows the code; scripts(id) lists all code.',
  };
}

export function events(store, { id, kind, text, page, after = 0, limit = 50 }) {
  const { pages, started } = session(store, id), low = text?.toLowerCase();
  const hits = all(store, id).filter(x => x.event > after && (!kind || x.kind === kind) && (!page || pageNumber(pages, x.page) === page) && (!low || `${said(x)} ${place(x.who)} ${x.worker ?? ''}`.toLowerCase().includes(low)));
  return { total: hits.length, events: hits.slice(0, limit).map(x => ({ event: x.event, ms: x.at - started, page: pageNumber(pages, x.page), what: said(x), who: place(x.who), ...(x.worker && { worker: x.worker }), ...(x.world && { extension: x.world }) })), ...(hits.length > limit && { more: `after: ${hits[limit - 1].event}` }) };
}

// The chain runs from the event back to what started it. A gap is a place where the recording does not know.
export function why(store, id) {
  const r = store.all('SELECT id, instance, data FROM events WHERE id=?', id)[0];
  if (!r) throw new Error(`No event ${id}`);
  const x = load(r), { pages, started } = session(store, r.instance);
  return { event: id, instance: r.instance, ms: x.at - started, page: pageNumber(pages, x.page), what: said(x), who: place(x.who), process: x.pid ?? null, ...(x.worker && { worker: x.worker }), ...(x.stack && { stack: x.stack.map(place) }),
    ...(x.site && { site: x.site }), ...(x.request && { request: x.request }), ...(x.body && { body: x.body }), because: x.why.map(w => w.gap ? { unknown: w.gap } : { what: w.what, who: place(w.who) }) };
}

const isPrivate = x => x.kind === 'store' || x.group === 'Storage';
// The exact value from the C++ recording. The short text in an event is only its beginning.
export function value(store, { event, argument, offset = 0, length = 8000 }, secret) {
  const r = store.all('SELECT id, instance, data FROM events WHERE id=?', event)[0];
  if (!r) throw new Error(`No event ${event}`);
  const x = load(r), file = path.join(store.dir, 'recordings', `${r.instance}.c1rec`);
  if (!x.mark) throw new Error(`Event ${event} has no recorded value: only reads and script cookies seen by the C++ recorder do`);
  if (!fs.existsSync(file)) throw new Error(`The recording of instance ${r.instance} is not there; it is saved when the session ends`);
  const f = recordAt(file, x.mark)?.fields;
  if (!f) throw new Error(`Event ${event} was not found in the recording`);
  const given = f.arguments ?? [], a = argument === undefined ? { value: f.value, kind: f.valueKind } : given[argument - 1];
  if (!a) throw new Error(`Event ${event} has ${given.length} arguments`);
  const out = { event, what: x.api ?? x.name, of: argument === undefined ? 'value' : `argument ${argument}`, ...(a.kind && { type: a.kind }) }, hide = isPrivate(x) ? secret : v => v;
  if (argument === undefined && given.length) out.arguments = given.map(g => hide(show(g.value, g.kind)));
  const text = typeof a.value === 'string', v = a.value;
  if (!text && !(Buffer.isBuffer(v) && v.length)) return { ...out, value: Buffer.isBuffer(v) ? null : a.kind === 'boolean' ? !!v : typeof v === 'number' && !Number.isFinite(v) ? String(v) : hide(v) };
  if (hide(v) !== v) return { ...out, value: hide(v) };
  const part = v.slice(offset, offset + length);
  return { ...out, size: v.length, unit: text ? 'characters' : 'bytes, shown as hex', offset, value: text ? part : part.toString('hex'), more: offset + part.length < v.length };
}
