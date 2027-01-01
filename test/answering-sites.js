// Two servers of our own that answer in every way a request can end, and a page that asks for all of them one after
// the other. The second server is another origin, so the browser refuses its answers unless they allow the page.
import http from 'node:http';
import net from 'node:net';

const JSON_TYPE = { 'content-type': 'application/json' };
const KEPT = { 'cache-control': 'max-age=600' };
const ANSWERS = {
  '/401': (q, r) => r.writeHead(401, JSON_TYPE).end('{"needs":"a key"}'),
  '/403': (q, r) => r.writeHead(403, JSON_TYPE).end('{"robot":true}'),
  '/500': (q, r) => r.writeHead(500, JSON_TYPE).end('{}'),
  '/204': (q, r) => r.writeHead(204).end(),
  '/to-403': (q, r) => r.writeHead(302, { location: '/403' }).end(),
  '/to-204': (q, r) => r.writeHead(302, { location: '/204' }).end(),
  '/kept': (q, r) => r.writeHead(200, { ...JSON_TYPE, ...KEPT }).end('{}'),
  '/corp': (q, r) => r.writeHead(200, { ...JSON_TYPE, 'cross-origin-resource-policy': 'same-origin' }).end('{}'),
  '/orb': (q, r) => r.writeHead(200, { ...JSON_TYPE, 'x-content-type-options': 'nosniff' }).end('{"a":1}'),
  '/tag': (q, r) => {
    const tag = { etag: '"one"', 'cache-control': 'no-cache' };
    if (q.headers['if-none-match']) r.writeHead(304, tag).end();
    else r.writeHead(200, { ...JSON_TYPE, ...tag }).end('{}');
  },
  // The beginning of an answer, and then nothing more.
  '/slow-403': (q, r) => r.writeHead(403, JSON_TYPE).write('{"robot":'),
  '/never': () => {},
  '/cut': (q, r) => {
    r.writeHead(200, { 'content-type': 'text/plain', 'content-length': 1000 }).write('the first part');
    setTimeout(() => r.destroy(), 100);
  },
  '/empty': (q, r) => r.destroy(),
  '/strict': (q, r) => {
    const html = `<script>fetch('/csp').catch(() => {}).finally(() => parent.postMessage('strict', '*'))</script>`;
    r.writeHead(200, { 'content-type': 'text/html', 'content-security-policy': "connect-src 'none'" }).end(html);
  },
};

const pageFor = ({
  other,
  closed,
}) => `<!doctype html><title>answers</title><link rel=icon href="data:,"><script type=module>
const pause = (ms) => new Promise((go) => setTimeout(go, ms));
const get = (url, how) => fetch(url, how).then((r) => r.text()).catch(() => {});
const aborted = async (url) => {
  const end = new AbortController();
  const asked = fetch(url, { signal: end.signal }).catch(() => {});
  await pause(300);
  end.abort();
  await asked;
};
const picture = (src) => new Promise((go) => { const i = new Image(); i.onload = i.onerror = go; i.src = src; });
for (const path of ['/401', '/500', '/204', '/to-403', '/cut', '/empty', '/tag', '/tag', '/kept', '/kept']) await get(path);
await get('/to-204', { redirect: 'error' });
await get('${other}/403');
await get('${other}/403?preflight', { headers: { 'x-asks-first': '1' } });
await get('${other}/corp', { mode: 'no-cors' });
await picture('${other}/orb');
await aborted('/slow-403');
await aborted('/never');
await get('${closed}/refused');
await get('http://nothing.invalid/unknown');
await new Promise((go) => { const s = new WebSocket('${other.replace('http', 'ws')}/socket'); s.onerror = s.onclose = go; });
const strict = new Promise((go) => { onmessage = go; });
document.body.append(Object.assign(document.createElement('iframe'), { src: '/strict' }));
await strict;
await get('/done');
</script>`;

const listening = async (server) => {
  await new Promise((go) => {
    server.listen(0, '127.0.0.1', go);
  });
  return `http://127.0.0.1:${server.address().port}`;
};

/** Gives { home, other, closed, done }: the address of the page, and what ends when the page asked for all. */
export async function answeringSites(t) {
  const done = Promise.withResolvers();
  let page = '';
  const answer = (q, r) => {
    const path = q.url.split('?')[0];
    if (path === '/') r.writeHead(200, { 'content-type': 'text/html' }).end(page);
    else if (ANSWERS[path]) ANSWERS[path](q, r);
    else r.writeHead(path === '/done' ? 200 : 404).end();
    if (path === '/done') done.resolve();
  };
  const [first, second, gone] = [http.createServer(answer), http.createServer(answer), net.createServer()];
  second.on('upgrade', (q, socket) => socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n'));
  const [home, other, closed] = await Promise.all([first, second, gone].map(listening));
  await new Promise((go) => {
    gone.close(go); // Nobody listens there any more
  });
  page = pageFor({ other, closed });
  t.after(() => {
    for (const server of [first, second]) {
      server.closeAllConnections();
      server.close();
    }
  });
  return { home, other, closed, done: done.promise };
}
