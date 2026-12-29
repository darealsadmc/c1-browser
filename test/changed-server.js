// The page of C1 as it is served, with some answers of the browser changed.
import http from 'node:http';
import { serveInterface } from '../scripts/interface.js';

/** change(name): a text in place of the answer, null for none, undefined for the real one. Gives the address. */
export async function serveChanged(t, recording, change) {
  const real = await serveInterface(recording);
  const server = http.createServer(async (q, r) => {
    const other = change(q.url.slice(1));
    if (other === null) {
      q.socket.destroy(); // What a chrome:// page sees when the browser does not know the question
      return;
    }
    const answer = await fetch(real.url + q.url.slice(1));
    r.setHeader('content-type', answer.headers.get('content-type') ?? 'application/json');
    r.end(other ?? Buffer.from(await answer.arrayBuffer()));
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => (server.close(), server.closeAllConnections(), real.close()));
  return `http://127.0.0.1:${server.address().port}/`;
}
