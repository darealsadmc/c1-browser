// The WebSockets of a recording, so that a replay gives each page the messages that its servers sent.
// engine/socket_tape.h reads the table and says when each one comes.
import { Buffer } from './platform.js';
import { Wire } from './wire.js';

const varint = (n) => {
  const out = [];
  for (; n >= 128; n = Math.floor(n / 128)) out.push((n % 128) + 128);
  return Buffer.from([...out, n]);
};
const sized = (bytes) => [varint(bytes.length), Buffer.from(bytes)];
const text = (s) => sized(Buffer.from(s, 'utf8'));

const END = { open: 0, server: 1, page: 2, broken: 3 };
const TEXT = 1;
const BINARY = 2;
const isSocket = (url) => /^wss?:/.test(url ?? '');
const headerOf = (lines, name) => lines?.find(([n]) => n.toLowerCase() === name)?.[1] ?? '';

// The messages of the server, each with the number that the page had sent before it. The list ends where something was
// lost, because the page would read something else than it did, and at another time.
function messagesOf(socket) {
  const messages = [];
  let sent = 0;
  for (const m of socket?.messages ?? []) {
    if (!m.whole || m.hole) break;
    if (m.sent) sent++;
    else if (m.opcode === TEXT || m.opcode === BINARY)
      messages.push({ after: sent, binary: m.opcode === BINARY, bytes: m.bytes });
  }
  return { messages, sent };
}

// Older recordings do not say who closed a connection. If the page did and the replay closes first, what the page still
// sends is lost, so then the page has to do it.
function endOf({ socket, error }, byPage) {
  if (!socket?.closed || !socket.whole) return END.open;
  if (error) return END.broken;
  return byPage === 0 ? END.server : END.page;
}

/** Feed it the records of a recording. */
export class SocketBook {
  #wire = new Wire();
  #tasks = new Map(); // Number of a connection in the network service -> who closed it, once that is known
  #threads = new Map();
  #realms = new Map();
  #askers = []; // { process, url, realm }, for each connection that a page opened, until it is found
  #done = [];

  add(r) {
    const thread = `${r.process}:${r.stream}`;
    const f = r.fields;
    if (r.kind === 'StreamBegin') this.#threads.set(thread, f.type === 'worker');
    else if (r.kind === 'RealmBegin') {
      if (f.world === undefined) this.#realm(`${thread}:${r.realm}`, thread, f);
    } else if (r.kind === 'Answers' && f.url !== undefined) this.#realm(`${thread}:${r.realm}`, thread, f);
    else if (r.kind === 'RequestStart' && isSocket(f.url))
      this.#askers.push({ process: r.process, url: f.url, realm: `${thread}:${r.realm}` });
    else if (r.kind === 'NetworkRequest' && isSocket(f.url)) this.#tasks.set(f.task, undefined);
    if (!this.#tasks.has(f.task) || !(r.kind.startsWith('Network') || r.kind === 'SocketData')) return;
    if (r.kind === 'NetworkEnd') this.#tasks.set(f.task, f.type);
    this.#done.push(...this.#wire.feed([r]));
  }
  #realm(at, thread, { url = '', path = '' }) {
    if (this.#realms.has(at)) this.#realms.get(at).url = url;
    else this.#realms.set(at, { url, path, worker: !!this.#threads.get(thread), sockets: [] });
  }

  // The network service gets the page process and the address of a WebSocket and no number for it. Two of one process
  // to the same address are taken in the order in which they were opened.
  #askerOf({ process, hops: [{ url }] }) {
    const at = this.#askers.findIndex((a) => a.process === process && a.url === url);
    return at < 0 ? undefined : this.#realms.get(this.#askers.splice(at, 1)[0].realm);
  }

  /**
   * [{ url, path, worker, sockets, packed }], one for each page, frame and worker that opened a connection. Ask once,
   * at the end.
   */
  tables() {
    const all = [...this.#done, ...this.#wire.rest()].sort((a, b) => a.hops[0].at - b.hops[0].at);
    for (const one of all) {
      const hop = one.hops.at(-1);
      const { messages, sent } = messagesOf(one.socket);
      const end = endOf(one, this.#tasks.get(one.task));
      this.#askerOf(one)?.sockets.push({
        address: one.hops[0].url,
        protocol: headerOf(hop.got, 'sec-websocket-protocol'),
        extensions: headerOf(hop.got, 'sec-websocket-extensions'),
        opened: hop.status === 101,
        messages,
        end,
        endAfter: sent,
        code: one.socket?.closed?.code ?? 0,
        reason: one.socket?.closed?.reason ?? '',
      });
    }
    return [...this.#realms.values()]
      .filter((realm) => realm.sockets.length)
      .map((realm) => ({ ...realm, packed: packSockets(realm.sockets) }));
  }
}

/** The rows as the engine reads them. */
function packSockets(sockets) {
  const out = [];
  for (const s of sockets) {
    out.push(...text(s.address), ...text(s.protocol), ...text(s.extensions), Buffer.from([s.opened ? 1 : 0]));
    out.push(varint(s.messages.length));
    for (const m of s.messages) out.push(varint(m.after), Buffer.from([m.binary ? 1 : 0]), ...sized(m.bytes));
    out.push(Buffer.from([s.end]), varint(s.endAfter), varint(s.code), ...text(s.reason));
  }
  return Buffer.concat(out);
}
