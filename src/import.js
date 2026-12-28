// Turns files of the C++ recorder into a saved session, the same kind `live` saves, without any help from the debugging interface.
import fs from 'node:fs';
import { EngineItems } from './engine.js';
import { Wire } from './wire.js';

const J = JSON.stringify, PIECE = 8 << 20, BODY = 4000;
const TYPES = { document: 'Document', iframe: 'Document', frame: 'Document', script: 'Script', worker: 'Script', sharedworker: 'Script', serviceworker: 'Script', style: 'Stylesheet', image: 'Image', font: 'Font', audio: 'Media', video: 'Media', empty: 'Fetch' };
const header = (list, name) => list?.find(([k]) => k.toLowerCase() === name)?.[1];
const headers = list => { const o = {}; for (const [k, v] of list ?? []) o[k] = k in o ? `${o[k]}\n${v}` : v; return o; };
const plain = url => url.split('#')[0];
const named = f => ({ ...f, fn: f.fn || (f.range ? '(no name)' : '(top level)') });

export function importRecording(store, files, { label = 'recorded', url, config = {} } = {}) {
  files = [files].flat();
  const instance = store.insert('instances', { label, url: url ?? '', started: new Date().toISOString(), config: '{}' });
  const wire = new Wire(), requests = [], frames = new Map(), documents = [], tops = new Map(), items = [], pages = new Map(), scripts = [];
  let clock = null, first = null;
  const wall = ms => clock === null ? 0 : Math.round(ms + clock);
  const engine = new EngineItems(s => { const id = store.insert('scripts', { instance, url: s.url, kind: s.kind, hash: store.put(Buffer.isBuffer(s.source) ? s.source : Buffer.from(s.source)), stack: s.stack.length ? J(s.stack) : null, line: s.line, col: s.column, world: s.world, failed: s.failed ? 1 : null }); scripts.push([id, s.frame, s.mark[0]]); return id; });
  engine.seen = r => {
    const f = r.fields, ms = r.time / 1e6;
    if (r.kind === 'PartBegin') { clock ??= f.value - ms; first ??= f.value; }
    // Brave's own code can be the first to run in a frame, or the only one. It still says that the frame is there.
    if (r.kind === 'RealmBegin' && f.frame) {
      const top = f.top ?? f.frame; frames.set(f.frame, top); tops.set(r.process, (tops.get(r.process) ?? new Set()).add(top)); documents.push({ url: plain(f.url ?? ''), page: top, at: ms });
      if (f.frame === top && /^(https?|file):/.test(f.url)) pages.set(top, { id: top, url: f.url, title: '' });
    }
    requests.push(...wire.feed([r]));
  };
  for (const [i, file] of files.entries()) {
    if (i) engine.nextPart();
    const fd = fs.openSync(file), piece = Buffer.alloc(PIECE);
    try { for (let n; (n = fs.readSync(fd, piece, 0, PIECE, null));) items.push(...engine.feed(Buffer.from(piece.subarray(0, n)))); } finally { fs.closeSync(fd); }
  }
  items.push(...engine.rest()); requests.push(...wire.rest());
  // A worker is on a page, but does not say which. It is only named when its process has just one.
  const only = process => { const t = tops.get(process); return t?.size === 1 ? [...t][0] : undefined; };
  const pageOf = (frame, process) => frame ? frames.get(frame) ?? frame : only(process);
  for (const [id, frame, process] of scripts) store.update('scripts', id, { target: pageOf(frame, process) ?? null });

  const events = [], byRequest = new Map(), askers = new Map(), moves = [];
  for (const i of items) if (i.kind === 'request') { if (i.request !== undefined) askers.set(`${i.mark[0]}:${i.request}`, i); else moves.push(i); }
  requests.sort((a, b) => (a.hops[0]?.at ?? 0) - (b.hops[0]?.at ?? 0));
  for (const r of requests) {
    if (!r.hops.length) continue;
    const begun = r.hops[0].at / 1e6, last = r.hops.at(-1), dest = header(r.hops.find(h => h.sent)?.sent, 'sec-fetch-dest');
    let asker = r.id !== undefined ? askers.get(`${r.process}:${r.id}`) : undefined;
    if (!asker) { const k = moves.findIndex(m => plain(m.address) === plain(r.hops[0].url) && Math.abs(m.time - begun) < 5000); if (k >= 0) asker = moves.splice(k, 1)[0]; }
    const born = documents.find(d => d.url === plain(last.url) && d.at >= begun && d.at < begun + 30000);
    const page = asker ? pageOf(asker.target ?? asker.frame, asker.mark[0]) : r.process ? only(r.process) : born?.page, stack = (asker?.stack ?? []).map(named), own = !r.process && !asker && !born && !TYPES[dest];
    r.hops.forEach((h, n) => {
      const end = n === r.hops.length - 1, got = headers(h.got), method = h.method ?? 'GET', type = header(h.sent, 'access-control-request-method') ? 'Preflight' : TYPES[dest] ?? (own ? 'Browser' : 'Other');
      const row = store.insert('requests', { instance, target: own ? 'browser' : page ?? null, url: h.url, method, type, req_headers: J(headers(h.sent)), initiator: J({ type: stack.length ? 'script' : 'other' }), status: h.status ?? null, mime: header(h.got, 'content-type')?.split(';')[0] ?? null, resp_headers: J(got),
        ...(!n && r.upload.bytes.length && { req_body: store.put(r.upload.bytes) }), ...(end && r.body.bytes.length && { resp_body: store.put(r.body.bytes) }), ...(end && r.error && { error: `net error ${r.error}` }) });
      if (!n && !r.upload.whole) store.insert('gaps', { instance, what: 'upload', detail: `request ${row}: part of what was sent was lost` });
      if (end && !r.body.whole) store.insert('gaps', { instance, what: 'response-body', detail: `request ${row}: ${r.ended ? 'part of the answer was lost' : 'still running when the recording ended'}` });
      if (end && r.body.packed) store.insert('gaps', { instance, what: 'response-body', detail: `request ${row}: still packed as ${r.body.packed}` });
      if (own) return; // The browser asked for itself. Kept as a request, but no page did it.
      const item = { kind: 'send', at: wall(h.at / 1e6), page, request: row, method, url: h.url, type, status: h.status, cached: h.cached || undefined, sent: n ? 0 : r.upload.bytes.length, ...(!n && r.upload.bytes.length && { body: r.upload.bytes.subarray(0, BODY).toString('utf8') }), received: end ? r.body.bytes.length : 0, ...(end && r.error && { error: `net error ${r.error}` }),
        ...(stack.length && { who: stack[0], stack, exact: true }), why: n ? [{ what: 'the server redirected here', who: { url: r.hops[n - 1].url } }] : stack.length ? [] : [{ gap: 'no script asked: the HTML, the browser or the person did' }] };
      if (!page) item.why.push({ gap: 'the page is not known: nothing ran in this frame' });
      events.push(item); if (!n && r.id !== undefined) byRequest.set(`${r.id}`, item);
    });
  }
  for (const { frame, deeper, stack, time, ...i } of items) {
    if (i.kind === 'request') continue;
    if (i.by === 'server') { const r = byRequest.get(`${i.request}`); events.push({ at: wall(time), ...i, page: r?.page, request: r?.request, why: [] }); continue; }
    const did = i.kind === 'message' ? (i.how === 'sent' ? `a script sent a message with ${i.name}` : 'a message arrived') : i.kind === 'store' ? `a script used ${i.api}` : i.how.startsWith('was') ? `${i.name} ${i.how}; a script had asked` : `a script ${i.how} ${i.name}`;
    events.push({ at: wall(time), page: pageOf(frame, i.mark[0]), ...i, why: [{ what: did, who: i.who }, ...(i.from ? [{ what: 'sent by', who: i.from.who ?? { url: i.from.url } }] : []), ...stack.slice(1).map(who => ({ what: 'called from', who })), ...(deeper ? [{ gap: 'more callers than are kept' }] : []), { gap: 'what started this code is only known to a watched session' }] });
  }
  events.sort((a, b) => a.at - b.at).forEach((e, n) => { e.id = n + 1; });
  store.saveEvents(instance, events);
  for (const p of engine.finish()) store.insert('gaps', { instance, what: 'recording', detail: p });
  store.update('instances', instance, { url: url ?? [...pages.values()][0]?.url ?? '', ...(first && { started: new Date(first).toISOString() }), ended: new Date(events.length ? events.at(-1).at : Date.now()).toISOString(), config: J({ live: true, recorded: true, ...config, pages: [...pages.values()] }) });
  return instance;
}
