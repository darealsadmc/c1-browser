import http from 'node:http';
// A small page using the features the recorder has to see: eval, Function, a Blob worker, WASM, a redirect, and a
// signed POST.
const WASM = [
  0, 97, 115, 109, 1, 0, 0, 0, 1, 7, 1, 96, 2, 127, 127, 1, 127, 3, 2, 1, 0, 7, 7, 1, 3, 97, 100, 100, 0, 0, 10, 9, 1,
  7, 0, 32, 0, 32, 1, 106, 11,
];
const PAGE = `<!doctype html><link rel=icon href="data:,"><body><script>(async () => {
  debugger;
  const e = eval('/*from-eval*/ 40 + 2'), f = new Function('return "from-function"')();
  const { instance } = await WebAssembly.instantiate(new Uint8Array([${WASM}]));
  const w = new Worker(URL.createObjectURL(new Blob(['/*from-worker*/ fetch("' + location.origin + '/worker").then(r => r.text()).then(t => postMessage(t))'])));
  const worker = await new Promise(r => { w.onmessage = m => r(m.data); });
  const seed = await (await fetch('/redirect')).text();
  document.cookie = 'js=1';
  const c = document.createElement('canvas'), x = c.getContext('2d');
  x.fillStyle = '#f60'; x.fillRect(0, 0, 90, 30); x.fillStyle = '#069'; x.font = '16px Arial'; x.fillText('c1 probe', 2, 20);
  const payload = { e, f, wasm: instance.exports.add(2, 3), worker, seed, lang: navigator.language, canvas: c.toDataURL(), rand: Math.random(), now: Date.now() };
  await fetch('/submit?v=1', { method: 'POST', body: JSON.stringify({ p: btoa(JSON.stringify(payload)) }) });
})()</script>`;
export async function serve() {
  const hits = [];
  const server = http.createServer((q, s) => {
    hits.push(q.url);
    q.resume();
    if (q.url === '/')
      s.setHeader('set-cookie', ['a=1; HttpOnly', 'b=2']).setHeader('content-type', 'text/html').end(PAGE);
    else if (q.url === '/redirect') s.writeHead(302, { location: '/seed' }).end();
    else if (q.url === '/seed') s.end('seed-value');
    else if (q.url === '/worker') s.setHeader('access-control-allow-origin', '*').end('worker-value');
    else s.end('ok');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  server.unref(); // a failed test must end, not wait on this server
  return {
    url: `http://127.0.0.1:${server.address().port}/`,
    hits,
    close: () => {
      server.closeAllConnections();
      return new Promise((r) => server.close(r));
    },
  };
}
