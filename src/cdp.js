import net from 'node:net';

const END = '\0'; // Between two messages on a pipe, as Chromium does it

// Minimal DevTools Protocol client using flat sessions, over a debugging port or over C1's own pipe.
export class Cdp {
  #write;
  #open = true;
  #next = 1;
  #calls = new Map();
  #handlers = new Set();
  static async connect(url) {
    const c = new Cdp(),
      ws = new WebSocket(url);
    c.#write = (text) => ws.send(text);
    await new Promise((ok, no) => {
      ws.onopen = ok;
      ws.onerror = () => no(new Error('CDP connect failed'));
    });
    c.closed = new Promise((r) => {
      ws.onclose = () => {
        c.#end();
        r();
      };
    });
    ws.onmessage = (e) => c.#receive(JSON.parse(e.data));
    return c;
  }
  static async overPipe(name) {
    const c = new Cdp(),
      pipe = net.connect(name);
    c.#write = (text) => pipe.write(text + END);
    await new Promise((ok, no) => {
      pipe.once('connect', ok);
      pipe.once('error', () => no(new Error('C1 does not answer. Is it still open, and are agents allowed?')));
    });
    c.closed = new Promise((r) => {
      pipe.once('close', () => {
        c.#end();
        r();
      });
    });
    c.disconnect = () => pipe.destroy();
    pipe.on('error', () => {}); // The end is told by `closed`.
    let rest = [];
    pipe.on('data', (bytes) => {
      let from = 0;
      for (let at; (at = bytes.indexOf(0, from)) >= 0; from = at + 1) {
        c.#receive(JSON.parse(Buffer.concat([...rest, bytes.subarray(from, at)]).toString('utf8')));
        rest = [];
      }
      if (from < bytes.length) rest.push(bytes.subarray(from));
    });
    return c;
  }
  #end() {
    this.#open = false;
    for (const { no, method } of this.#calls.values()) no(new Error(`${method}: browser closed`));
    this.#calls.clear();
  }
  #receive(m) {
    if (m.id) {
      const call = this.#calls.get(m.id);
      this.#calls.delete(m.id);
      if (m.error) call?.no(new Error(`${call.method}: ${m.error.message}`));
      else call?.ok(m.result);
    } else {
      // Chromium does not answer what was still being asked when it takes a page away.
      if (m.method === 'Target.detachedFromTarget') {
        for (const [id, call] of this.#calls) {
          if (call.sessionId !== m.params.sessionId) continue;
          this.#calls.delete(id);
          call.no(new Error(`${call.method}: the page was taken away`));
        }
      }
      for (const h of this.#handlers) h(m.method, m.params, m.sessionId);
    }
  }
  onEvent(h) {
    this.#handlers.add(h);
  }
  send(method, params = {}, sessionId) {
    if (!this.#open) return Promise.reject(new Error(`${method}: browser closed`));
    const id = this.#next++;
    return new Promise((ok, no) => {
      this.#calls.set(id, { ok, no, method, sessionId });
      this.#write(JSON.stringify({ id, method, params, sessionId }));
    });
  }
}
