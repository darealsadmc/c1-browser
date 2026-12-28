// Minimal DevTools Protocol client using flat sessions. Swapped out for the native pipe once the fork exists.
export class Cdp {
  #ws; #next = 1; #calls = new Map(); #handlers = new Set();
  static async connect(url) {
    const c = new Cdp();
    c.#ws = new WebSocket(url);
    await new Promise((ok, no) => { c.#ws.onopen = ok; c.#ws.onerror = () => no(new Error('CDP connect failed')); });
    c.closed = new Promise(r => { c.#ws.onclose = () => { c.#failAll(); r(); }; });
    c.#ws.onmessage = e => c.#receive(JSON.parse(e.data));
    return c;
  }
  #failAll() {
    for (const { no, method } of this.#calls.values()) no(new Error(`${method}: browser closed`));
    this.#calls.clear();
  }
  #receive(m) {
    if (m.id) {
      const call = this.#calls.get(m.id);
      this.#calls.delete(m.id);
      if (m.error) call?.no(new Error(`${call.method}: ${m.error.message}`)); else call?.ok(m.result);
    } else for (const h of this.#handlers) h(m.method, m.params, m.sessionId);
  }
  onEvent(h) { this.#handlers.add(h); }
  send(method, params = {}, sessionId) {
    if (this.#ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error(`${method}: browser closed`));
    const id = this.#next++;
    return new Promise((ok, no) => {
      this.#calls.set(id, { ok, no, method });
      this.#ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }
}
