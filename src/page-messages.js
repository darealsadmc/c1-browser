// What a page sent and got past its requests: WebRTC data channels and WebTransport. The debugging interface does not
// tell of these messages, but the recording of the engine holds them. WebSockets are in both and are not taken here.
import { sitesOf } from './hidden-places.js';
import { Wire } from './wire.js';

const TEXT = 1;
const BINARY = 2;

export class PageMessages {
  #wire = new Wire();
  #tasks = new Set(); // Of WebTransport. The bodies of all other requests would be held for nothing.
  #channels = [];
  #realms = new Map(); // Process, stream and number -> the fields that places know a realm by
  #done = [];

  /** Takes one record of the engine. */
  add(record) {
    const { kind, fields: f } = record;
    const at = `${record.process}:${record.stream}:${record.realm}`;
    if (kind === 'RealmBegin') this.#realms.set(at, f);
    if (kind === 'PeerData') this.#addPeer(f, this.#realms.get(at) ?? {});
    if (kind === 'NetworkRequest' && f.method === 'WebTransport') this.#tasks.add(f.task);
    if (this.#tasks.has(f.task) && (kind.startsWith('Network') || kind === 'SocketData')) {
      this.#done.push(...this.#wire.feed([record]));
    }
  }

  #addPeer({ type, name, flags, value, total }, realm) {
    if (type !== TEXT && type !== BINARY) return; // How the two computers found each other
    const bytes = Buffer.from(value);
    const message = { sent: !!flags, opcode: type, bytes, whole: bytes.length === total };
    this.#channels.push({ url: `webrtc:${name || '(no name)'}`, realm, ...message });
  }

  /** Writes them into the store, as an import does it. `places` (RealmPlaces) says whose they are. */
  keep(store, instance, places) {
    const insert = (url, { sent, opcode, bytes }, sites) =>
      store.insert('frames', {
        instance,
        place: JSON.stringify(sites),
        url,
        direction: sent ? 'sent' : 'received',
        opcode,
        body: store.put(bytes),
      });
    for (const { url, ...message } of this.#channels) insert(url, message, places.of(message.realm));
    let cut = this.#channels.filter((m) => !m.whole).length;
    // The network service does not say which page opened such a connection, so it is of all that were there.
    const everywhere = [...new Set([...this.#realms.values()].flatMap((realm) => places.of(realm)))];
    for (const { hops, socket } of [...this.#done, ...this.#wire.rest()]) {
      const [{ url }] = hops;
      const sites = [...new Set([...sitesOf(url), ...everywhere])];
      store.insert('requests', {
        instance,
        place: JSON.stringify(sites),
        url,
        method: 'WebTransport',
        type: 'WebTransport',
        status: hops[0].status ?? null,
      });
      for (const message of socket?.messages ?? []) insert(url, message, sites);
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
