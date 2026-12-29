// What a page sent and got past its requests: WebRTC data channels and WebTransport. The debugging interface does not
// tell of these messages, but the recording of the engine holds them. WebSockets are in both and are not taken here.
import { Wire } from './wire.js';

const TEXT = 1;
const BINARY = 2;

export class PageMessages {
  #wire = new Wire();
  #tasks = new Set(); // Of WebTransport. The bodies of all other requests would be held for nothing.
  #channels = [];
  #done = [];

  /** Takes one record of the engine. */
  add(record) {
    const { kind, fields: f } = record;
    if (kind === 'PeerData') this.#addPeer(f);
    if (kind === 'NetworkRequest' && f.method === 'WebTransport') this.#tasks.add(f.task);
    if (this.#tasks.has(f.task) && (kind.startsWith('Network') || kind === 'SocketData')) {
      this.#done.push(...this.#wire.feed([record]));
    }
  }

  #addPeer({ type, name, flags, value, total }) {
    if (type !== TEXT && type !== BINARY) return; // How the two computers found each other
    const bytes = Buffer.from(value);
    const message = { sent: !!flags, opcode: type, bytes, whole: bytes.length === total };
    this.#channels.push({ url: `webrtc:${name || '(no name)'}`, ...message });
  }

  /** Writes them into the store, as an import does it. */
  keep(store, instance) {
    const insert = (url, { sent, opcode, bytes }) =>
      store.insert('frames', {
        instance,
        url,
        direction: sent ? 'sent' : 'received',
        opcode,
        body: store.put(bytes),
      });
    for (const { url, ...message } of this.#channels) insert(url, message);
    let cut = this.#channels.filter((m) => !m.whole).length;
    for (const { hops, socket } of [...this.#done, ...this.#wire.rest()]) {
      const [{ url }] = hops;
      store.insert('requests', {
        instance,
        url,
        method: 'WebTransport',
        type: 'WebTransport',
        status: hops[0].status ?? null,
      });
      for (const message of socket?.messages ?? []) insert(url, message);
      cut += (socket?.messages ?? []).filter((m) => !m.whole).length;
    }
    if (cut)
      store.insert('gaps', {
        instance,
        what: 'socket',
        detail: `${cut} ${cut === 1 ? 'message was' : 'messages were'} not kept whole`,
      });
  }
}
