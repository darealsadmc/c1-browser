// WebRTC as conversations: one per data channel, and one per connection for how the two computers found each other. The page process
// records it, because the network service only ever sees it encrypted.

const SETUP = new Set(['description', 'candidate']);
const KEPT = 2000; // Messages of one channel

// "candidate:842163049 1 udp 1677729535 203.0.113.7 46154 typ srflx ..." names the address the page learns or connects to.
export function addressOf(candidate) {
  const [, , , , address, port, , type] = candidate.split(' ');
  return address && port ? `${address}:${port}${type ? ` (${type})` : ''}` : undefined;
}

export class Peers {
  #all = new Map();
  // Adds one record of the engine. `item` is the same object each time for the same channel; `isNew` is true the first time.
  add(i) {
    const key = `${i.mark[0]}:${i.channel}`;
    let c = this.#all.get(key);
    const isNew = !c;
    if (isNew) {
      const setup = SETUP.has(i.type);
      c = {
        item: { kind: 'send', method: 'WebRTC', type: setup ? 'connection' : 'data channel', url: `webrtc:${setup ? 'connection' : i.label || '(no name)'}`, sent: 0, received: 0, messages: 0 },
        messages: [],
      };
      this.#all.set(key, c);
    }
    c.messages.push({ sent: i.sent, opcode: i.type === 'binary' ? 2 : 1, what: i.type, at: i.time, bytes: i.bytes, size: i.size, whole: i.bytes.length === i.size });
    if (c.messages.length > KEPT) c.messages.shift();
    c.item.messages++;
    c.item[i.sent ? 'sent' : 'received'] += i.size;
    const address = i.type === 'candidate' && addressOf(i.bytes.toString('utf8'));
    if (address) {
      const list = i.sent ? 'ownAddresses' : 'otherAddresses';
      c.item[list] = [...new Set([...c.item[list] ?? [], address])];
    }
    return { ...c, key, isNew };
  }
}
