// WebRTC as conversations: one per data channel, and one per connection for how the two computers found each other. The
// page process records it, because the network service only ever sees it encrypted.

const SETUP = new Set(['description', 'candidate']);
// Of one channel: messages, and their bytes. The first and the newest stay; what is between them makes room.
const KEPT = 2000;
const KEPT_BYTES = 32 << 20;

// "candidate:842163049 1 udp 1677729535 203.0.113.7 46154 typ srflx ..." names the address the page learns or connects
// to.
export function addressOf(candidate) {
  const [, , , , address, port, , type] = candidate.split(' ');
  return address && port ? `${address}:${port}${type ? ` (${type})` : ''}` : undefined;
}

export class Peers {
  #all = new Map();
  // Adds one record of the engine. `item` is the same object each time for the same channel; `isNew` is true the first
  // time.
  add(i) {
    const key = `${i.mark[0]}:${i.channel}`;
    let c = this.#all.get(key);
    const isNew = !c;
    if (isNew) {
      const setup = SETUP.has(i.type);
      c = {
        item: {
          kind: 'send',
          method: 'WebRTC',
          type: setup ? 'connection' : 'data channel',
          url: `webrtc:${setup ? 'connection' : i.label || '(no name)'}`,
          sent: 0,
          received: 0,
          messages: 0,
        },
        messages: [],
        size: 0, // Bytes of these messages
        counts: [0, 0], // Received and sent
      };
      this.#all.set(key, c);
    }
    // `n` is its number among those of its direction, from 1.
    c.messages.push({
      n: ++c.counts[i.sent ? 1 : 0],
      sent: i.sent,
      opcode: i.type === 'binary' ? 2 : 1,
      what: i.type,
      at: i.time,
      bytes: i.bytes,
      size: i.size,
      whole: i.bytes.length === i.size,
    });
    c.size += i.bytes.length;
    c.item.messages++;
    if (i.bytes.length !== i.size) c.item.cutMessages = (c.item.cutMessages ?? 0) + 1;
    while (c.messages.length > KEPT || (c.size > KEPT_BYTES && c.messages.length > 2)) {
      const [old] = c.messages.splice(Math.min(KEPT, c.messages.length) >> 1, 1);
      c.size -= old.bytes.length;
      c.item.leftMessages = (c.item.leftMessages ?? 0) + 1;
    }
    c.item[i.sent ? 'sent' : 'received'] += i.size;
    const address = i.type === 'candidate' && addressOf(i.bytes.toString('utf8'));
    if (address) {
      const list = i.sent ? 'ownAddresses' : 'otherAddresses';
      c.item[list] = [...new Set([...(c.item[list] ?? []), address])];
    }
    return { ...c, key, isNew };
  }
}
