// Serves the live screen, for a session that is running or a saved one.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const KEEP = 20000;

// `start` gives everything known so far; `watchers` is a set of functions that are told about each later change.
export async function serveScreen(start, watchers = new Set()) {
  const secret = crypto.randomBytes(16).toString('hex'), html = fs.readFileSync(path.join(import.meta.dirname, 'live.html'));
  const server = http.createServer((q, r) => {
    // Only this computer, only with the secret address, and never under another host's name.
    if (q.headers.host !== `127.0.0.1:${server.address().port}` || !q.url.startsWith(`/${secret}/`)) { r.writeHead(404).end(); return; }
    if (q.url === `/${secret}/`) { r.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'" }).end(html); return; }
    if (q.url !== `/${secret}/events`) { r.writeHead(404).end(); return; }
    r.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
    const w = (type, data) => r.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
    w('start', start()); watchers.add(w); q.on('close', () => watchers.delete(w));
  });
  await new Promise(ok => server.listen(0, '127.0.0.1', ok));
  return { address: `http://127.0.0.1:${server.address().port}/${secret}/`, close: () => { server.closeAllConnections(); server.close(); } };
}

// Shows a saved session the way it looked live. Each line also has the event number that commands and notes use.
export function openSaved(store, id) {
  const i = store.instance(id), config = JSON.parse(i.config ?? '{}');
  if (!config.live) throw new Error(`Instance ${id} is not a live session; use show`);
  const total = store.all('SELECT count(*) n FROM events WHERE instance=?', id)[0].n;
  const items = store.all('SELECT id, data FROM events WHERE instance=? ORDER BY item DESC LIMIT ?', id, KEEP).reverse().map(r => ({ ...JSON.parse(r.data), event: r.id }));
  const problems = store.all('SELECT what, detail FROM gaps WHERE instance=?', id).map(g => [`${g.what}: ${g.detail}`, 1]);
  if (total > KEEP) problems.unshift([`only the last ${KEEP} of ${total} events are shown; use events to read the others`, 1]);
  if (!i.ended) problems.unshift(['this session has no end: it is still running, or it was cut off', 1]);
  return serveScreen(() => ({ saved: { id: i.id, started: i.started }, product: i.browser, pages: config.pages, items, processes: [], problems }));
}
