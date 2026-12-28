import fs from 'node:fs';
import path from 'node:path';
import { recordAt, show } from './engine.js';

// Reads a saved live session back for an agent: short first, then one event at a time. Whatever is left out is counted.
const place = w => w ? `${w.fn ? `${w.fn} ` : ''}${w.url || '(no address)'}:${w.line ?? 0}:${w.column ?? 0}` : null;
const host = u => { try { return new URL(u).host || u.slice(0, 60); } catch { return String(u).slice(0, 60); } };
const top = (list, n) => list.length > n ? [...list.slice(0, n), `${list.length - n} more`] : list;

export function said(i) {
  if (i.kind === 'run') return `ran ${i.count} ${i.count === 1 ? 'time' : 'times'}, ${i.ms.toFixed(1)} ms`;
  if (i.kind === 'take') return i.how ? `${i.how} ${i.name}${i.args?.length ? `(${i.args.join(', ')})` : ''}${i.value !== undefined ? ` ${i.how === 'set' ? '' : '-> '}${i.value}` : ''}${i.count > 1 ? `, at least ${i.count} times` : ''}` : `read ${i.group}: ${i.name}`;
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
  return { total: list.length, scripts: list.slice(0, limit).map(s => ({ script: s.id, page: pageNumber(pages, s.target), kind: s.kind, url: s.url, size: store.get(s.hash).length, hash: s.hash, ...(s.stack && { made_by: place(JSON.parse(s.stack)[0]) }), ...(s.world && { extension: s.world }) })), ...(list.length > limit && { more: `after: ${list[limit - 1].id}` }) };
}

// The code at the place an event came from. `caller` 1 is the function itself, 2 the one that called it, and so on.
export function source(store, { event, caller = 1, around = 400 }) {
  const r = store.all('SELECT instance, data FROM events WHERE id=?', event)[0];
  if (!r) throw new Error(`No event ${event}`);
  const x = JSON.parse(r.data), callers = x.stack?.length ? x.stack : [x.who, ...x.why.filter(y => y.what === 'called from').map(y => y.who)].filter(Boolean), w = callers[caller - 1];
  if (!w) throw new Error(`Event ${event} has ${callers.length} known callers`);
  // Requests come from Chromium's trace, which names a file but not our script number. An address with several scripts is not guessed at.
  const found = w.script ? store.all('SELECT * FROM scripts WHERE id=?', w.script) : w.url ? store.all('SELECT * FROM scripts WHERE instance=? AND url=? AND world IS NULL', r.instance, w.url).filter(s => s.kind !== 'wasm' && offsetOf(store.get(s.hash).toString('utf8'), w, s) !== null) : [];
  if (found.length !== 1) throw new Error(found.length ? `${found.length} scripts at ${w.url} fit event ${event}; see scripts` : `The code behind event ${event} was not recorded`);
  const [s] = found, text = store.get(s.hash).toString('utf8');
  if (s.kind === 'wasm') return { event, script: s.id, where: place(w), note: 'WASM: the column is a byte offset in the module; read it with body', hash: s.hash };
  const at = offsetOf(text, w, s);
  if (at === null) throw new Error(`Script ${s.id} has no line ${w.line}, column ${w.column}`);
  const from = Math.max(0, at - around), to = Math.min(text.length, at + around);
  return { event, script: s.id, where: place(w), size: text.length, offset: from, before: text.slice(from, at), here: text.slice(at, to), hash: s.hash };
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
