// A page that talks to its server through a WebSocket does the same in a replay: it opens, gets each message when it
// had sent as many as then, and hears the end. No server is asked.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import http from 'node:http';
import test from 'node:test';
import { capture } from '../src/capture.js';
import { tell } from '../src/replay.js';
import { Store } from '../src/store.js';
import { skip } from './c1-page.js';

const TEXT = 1;
const BINARY = 2;
const CLOSE = 8;
const frame = (opcode, data) => Buffer.concat([Buffer.from([0x80 | opcode, data.length]), data]);

// Every message is short enough for one frame with a length of 7 bits.
function* framesIn(bytes) {
  for (let at = 0; at + 6 <= bytes.length;) {
    const length = bytes[at + 1] & 127;
    const mask = bytes.subarray(at + 2, at + 6);
    const data = Buffer.from(bytes.subarray(at + 6, at + 6 + length)).map((byte, n) => byte ^ mask[n % 4]);
    yield { opcode: bytes[at] & 15, data };
    at += 6 + length;
  }
}
// Greets, answers each text with its number and a message of bytes, and closes after the third one.
function talk(request, socket) {
  const key = `${request.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`;
  const answer = createHash('sha1').update(key).digest('base64');
  const head = ['HTTP/1.1 101 Switching Protocols', 'Upgrade: websocket', 'Connection: Upgrade'];
  socket.on('error', () => {});
  socket.write([...head, `Sec-WebSocket-Accept: ${answer}`, '', ''].join('\r\n'));
  socket.write(frame(TEXT, Buffer.from(`hello ${Math.random()}`)));
  let got = 0;
  socket.on('data', (bytes) => {
    for (const { opcode, data } of framesIn(bytes)) {
      if (opcode === CLOSE) {
        socket.end(); // The browser waits for that
        return;
      }
      if (++got > 3) continue; // Nothing may follow the closing frame
      socket.write(frame(TEXT, Buffer.from(`${got} ${data}`)));
      socket.write(frame(BINARY, Buffer.from([got, 0, 255])));
      if (got === 3)
        socket.write(frame(CLOSE, Buffer.concat([Buffer.from([4001 >> 8, 4001 & 255]), Buffer.from('enough')])));
    }
  });
}

const CODE = `const isWorker = typeof document === 'undefined';
  const seen = [];
  const socket = new WebSocket(location.origin.replace('http', 'ws') + '/socket');
  socket.binaryType = 'arraybuffer';
  socket.onopen = () => seen.push('open ' + socket.readyState);
  socket.onmessage = ({ data }) => {
    seen.push(typeof data === 'string' ? data : [...new Uint8Array(data)].join());
    if (typeof data === 'string') socket.send('I heard ' + seen.length);
  };
  socket.onclose = ({ code, reason, wasClean }) => {
    seen.push('closed ' + [code, reason, wasClean]);
    fetch('/result', { method: 'POST', body: JSON.stringify(seen) });
  };`;
const PAGES = { page: CODE, worker: "new Worker('/code.js');" };

for (const [name, script] of Object.entries(PAGES))
  test(`a WebSocket runs in a replay: ${name}`, { skip, todo: 'comes with build 53', timeout: 90000 }, async (t) => {
    let opened = 0;
    const sockets = new Set();
    const server = http.createServer((request, response) => {
      response.setHeader('content-type', request.url === '/code.js' ? 'text/javascript' : 'text/html');
      const html = `<!doctype html><title>t</title><link rel=icon href="data:,"><script>${script}</script>`;
      response.end(request.url === '/code.js' ? CODE : html);
    });
    server.on('connection', (socket) => sockets.add(socket));
    server.on('upgrade', (...given) => {
      opened++;
      talk(...given);
    });
    await new Promise((ok) => {
      server.listen(0, '127.0.0.1', ok);
    });
    const store = Store.temporary();
    t.after(() => {
      for (const socket of sockets) socket.destroy();
      server.close();
      store.remove();
    });
    const visit = async (replay) => {
      const url = `http://127.0.0.1:${server.address().port}/`;
      const id = await capture(store, url, { headless: true, idle: 1500, timeout: 30000, replay });
      const [sent] = store.all("SELECT req_body FROM requests WHERE instance=? AND url LIKE '%/result'", id);
      const { replay: report } = JSON.parse(store.instance(id).config);
      return { id, seen: sent?.req_body && JSON.parse(store.get(sent.req_body)), report };
    };
    const first = await visit();
    assert.equal(first.seen?.length, 9, JSON.stringify(first.seen));
    assert.equal(first.seen.at(-1), 'closed 4001,enough,true');
    const again = await visit(store.instance(first.id));
    assert.deepEqual(again.seen, first.seen, tell(again.report).join('\n'));
    assert.equal(opened, 1, 'the replay asked no server');
  });
