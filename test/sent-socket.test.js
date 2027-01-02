// A page that sends a reading through a WebSocket, in a header and in a cookie, replayed with another reading. A replay
// opens no connection: the browser takes the place of the server, so what goes through it is compared like a request.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import http from 'node:http';
import test from 'node:test';
import { Store } from '../src/store.js';
import { harness } from '../src/verbs.js';
import { skip } from './c1-page.js';

const page = (script) => `<!doctype html><title>t</title><link rel=icon href="data:,"><script>
const width = screen.width;
const post = (path, headers) => fetch(path, { method: 'POST', headers, body: '{"steady":"x"}' });
const address = location.origin.replace('http', 'ws') + '/socket';
${script}</script>`;
const PAGES = {
  '/message': page(`post('/in');
    const s = new WebSocket(address);
    s.onopen = () => s.send(JSON.stringify({ width }));
    s.onmessage = (e) => s.send('got ' + e.data);`),
  '/elsewhere': page(`document.cookie = 'w=' + width;
    post('/in', { Range: 'bytes=0-' + width, Accept: 'a/b' });
    new WebSocket(address + '?w=' + width);`),
};

// Greets everybody who connects and reads nothing.
function accept(request, socket) {
  const key = `${request.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`;
  const answer = createHash('sha1').update(key).digest('base64');
  const head = ['HTTP/1.1 101 Switching Protocols', 'Upgrade: websocket', 'Connection: Upgrade'];
  socket.on('error', () => {});
  socket.write([...head, `Sec-WebSocket-Accept: ${answer}`, '', ''].join('\r\n'));
  socket.write(Buffer.concat([Buffer.from([0x81, 5]), Buffer.from('hello')]));
}

async function site(t) {
  const server = http.createServer((request, response) => {
    const text = PAGES[request.url];
    response.setHeader('content-type', text ? 'text/html' : 'text/plain');
    response.end(text ?? 'ok');
  });
  const sockets = new Set();
  server.on('connection', (socket) => sockets.add(socket));
  server.on('upgrade', accept);
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });
  const store = Store.temporary();
  t.after(() => store.remove());
  const { call } = harness(store, { typed: true });
  const host = `127.0.0.1:${server.address().port}`;
  return { call, host, connections: () => sockets.size };
}
const CHANGE = { api: 'Screen.width', value: '1234' };
const fieldsOf = (list) => JSON.stringify(list.items);

test('a message through a WebSocket is compared', { skip, timeout: 120000 }, async (t) => {
  const { call, host, connections } = await site(t);
  const [{ id }] = await call('capture', { url: `http://${host}/message`, headless: true });
  const before = connections();
  const got = await call('test', { id, ...CHANGE, expect: 'same' });
  assert.equal(got.result, 'fail', JSON.stringify(got));
  assert.equal(got.changed.total, 1, 'the greeting was answered as before');
  assert.match(fieldsOf(got.changed), /\/socket message#1 data\(json\)\.width/);
  assert.equal(got.not_compared, undefined, JSON.stringify(got));
  const other = await call('test', { id, ...CHANGE, expect: 'same', where: 'steady' });
  assert.equal(other.result, 'pass', JSON.stringify(other));
  assert.equal(connections(), before, 'a replay reached the server');
});

test('an address of a WebSocket, a header and a cookie are compared', { skip, timeout: 120000 }, async (t) => {
  const { call, host } = await site(t);
  const [{ id }] = await call('capture', { url: `http://${host}/elsewhere`, headless: true });
  const got = await call('what_if', { id, ...CHANGE });
  assert.equal(got.changed?.total, 3, JSON.stringify(got));
  for (const field of [/\/socket#1 query\.w/, /\/in#1 header\.range/, /\(cookie\) 127\.0\.0\.1\/ w/]) {
    assert.match(fieldsOf(got.changed), field);
  }
  assert.equal(got.moves_by_itself, 0, JSON.stringify(got));
  assert.equal(got.not_compared, undefined, JSON.stringify(got));
});
