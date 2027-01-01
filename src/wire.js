// Puts the network service's own records together into whole requests, and WebSocket records into whole messages.
// Nothing here comes from the debugging interface.
import { Buffer, unpack } from './platform.js';

const lines = (text) =>
  (text ?? '')
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const i = l.indexOf(': ');
      return [l.slice(0, i), l.slice(i + 2)];
    });

// What Chromium says when a server does not open a WebSocket. Its code is recorded nowhere else.
const REFUSED = /^Error during WebSocket handshake: Unexpected response code: (\d{3})$/;

class Body {
  parts = [];
  size = 0;
  held = 0;
  whole = true;
  add(offset, bytes) {
    if (offset !== this.size) this.whole = false;
    this.parts.push(Buffer.from(bytes));
    this.size = offset + bytes.length;
    this.held += bytes.length;
  }
  // `missing`: how many bytes were not recorded, where the end says how many there were.
  end(total) {
    if (total !== this.size) this.whole = false;
    if (total > this.held) this.missing = total - this.held;
  }
}

// A WebSocket is one long request. Its messages come in pieces, and each direction counts its own bytes. WebTransport
// is the same with streams that run side by side; each of them is one message here, and what has no stream is a
// datagram.
class Socket {
  messages = []; // `hole`: something of the same direction was lost before it
  whole = true;
  #next = [0, 0];
  #open = new Map();
  add({ type, flags, offset, value, channel }, time) {
    const sent = flags & 1;
    const key = `${sent}:${channel ?? ''}`;
    const hole = offset !== this.#next[sent];
    this.#next[sent] = offset + value.length;
    // Which stream lost something is not known, so none of this direction is called whole.
    if (hole) for (const k of [...this.#open.keys()]) if (k.startsWith(`${sent}:`)) this.#finish(k, false);
    if (hole) this.whole = false;
    if (!this.#open.has(key)) {
      // The empty end of a stream whose last bytes were already closed by a hole is not a message.
      if (
        channel !== undefined &&
        !value.length &&
        (hole || this.messages.some((m) => m.stream === channel && m.sent === !!sent))
      )
        return;
      this.#open.set(key, {
        sent: !!sent,
        opcode: type,
        at: time,
        ...(channel !== undefined && { stream: channel }),
        ...(hole && { hole }),
        parts: [],
        whole: type !== 0 && !(hole && channel !== undefined),
      });
    }
    const m = this.#open.get(key);
    m.parts.push(Buffer.from(value));
    if (flags & 2) this.#finish(key, m.whole);
  }
  #finish(key, whole) {
    const { parts, ...m } = this.#open.get(key);
    this.messages.push({ ...m, bytes: Buffer.concat(parts), whole });
    this.#open.delete(key);
    if (!whole) this.whole = false;
  }
  end(received, sent) {
    // A stream may stay open until the connection goes. A WebSocket message may not.
    for (const [key, m] of [...this.#open])
      this.#finish(key, m.stream !== undefined && received !== undefined && m.whole);
    if (received !== undefined && (received !== this.#next[0] || sent !== this.#next[1])) this.whole = false;
    return this;
  }
}

export class Wire {
  #open = new Map();
  // Returns the finished requests among these records. Each has one hop per redirect; only the last one has an answer
  // with a body, and `uploads` says which of them sent the body of the request.
  feed(records) {
    const done = [];
    for (const { kind, time, fields: f } of records) {
      if (!kind.startsWith('Network') && kind !== 'SocketData') continue;
      let r = this.#open.get(f.task);
      if (!r) this.#open.set(f.task, (r = { task: f.task, hops: [], sent: new Body(), got: new Body(), encoding: [] }));
      const hop = r.hops.at(-1);
      if (kind === 'NetworkRequest' && f.url !== undefined) {
        r.id ??= f.request;
        r.process = f.process;
        if (f.flags & 1) r.isPrivate = true;
        if (f.method) r.method = f.method;
        r.hops.push({ url: f.url, at: time, ...(f.method && { method: f.method }) });
      } else if (kind === 'NetworkRequest') {
        if (hop) Object.assign(hop, { method: f.method, sent: lines(f.headers) });
      } else if (kind === 'NetworkResponse' && f.encoding !== undefined)
        r.encoding = f.encoding.split(',').filter(Boolean);
      else if (kind === 'NetworkResponse') {
        if (hop) Object.assign(hop, { status: f.result, began: time, cached: !!f.flags, got: lines(f.headers) });
      } else if (kind === 'NetworkData') (f.flags ? r.sent : r.got).add(f.offset, f.value);
      else if (kind === 'SocketData') (r.socket ??= new Socket()).add(f, time);
      else if (kind === 'NetworkEnd' && f.flags !== undefined) {
        this.#open.delete(f.task);
        r.socket = (r.socket ?? new Socket()).end(f.total, f.count);
        r.closed = { code: f.flags, reason: f.reason?.toString('utf8') ?? '' };
        const code = f.result && REFUSED.exec(r.closed.reason)?.[1];
        if (code && hop && hop.status === undefined) Object.assign(hop, { status: Number(code), isRefused: true });
        r.sent.end(0);
        r.got.end(0);
        done.push(finish(r, f.result, time));
      } else if (kind === 'NetworkEnd') {
        this.#open.delete(f.task);
        r.got.end(f.total);
        r.sent.end(f.count);
        done.push(finish(r, f.result, time));
      }
    }
    return done;
  }
  // Requests that were still running when the recording ended. Their bodies may be cut.
  rest() {
    const all = [...this.#open.values()].map((r) => {
      r.got.whole = false;
      r.socket?.end();
      return finish(r);
    });
    this.#open.clear();
    return all;
  }
}

// Which hops sent the body. Chromium sends it again when a redirect keeps the method, and the recorder writes it only
// once.
function markUploads(hops) {
  hops.forEach((hop, n) => {
    const before = hops[n - 1];
    hop.uploads = !before || (before.uploads && hop.method !== undefined && hop.method === before.method);
  });
}

function finish({ task, id, process, isPrivate, method, hops, sent, got, encoding, socket, closed }, error, ended) {
  markUploads(hops);
  const out = {
    task,
    id,
    process,
    ...(isPrivate && { isPrivate }),
    ...(method && { method }),
    hops,
    ended,
    ...(socket && { socket: { messages: socket.messages, whole: socket.whole, closed } }),
    ...(error && { error: -error }),
    upload: { bytes: Buffer.concat(sent.parts), whole: sent.whole },
  };
  let bytes = Buffer.concat(got.parts),
    packed = '';
  // Packed bytes with a hole cannot be unpacked, so they are kept as they are and say so.
  if (encoding.length)
    try {
      if (!got.whole) throw new Error('incomplete');
      for (const e of encoding) bytes = unpack(e, bytes);
    } catch {
      bytes = Buffer.concat(got.parts);
      packed = encoding.join(',');
    }
  return {
    ...out,
    body: { bytes, whole: got.whole, ...(got.missing && { missing: got.missing }), ...(packed && { packed }) },
  };
}
