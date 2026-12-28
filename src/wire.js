// Puts the network service's own records together into whole requests. Nothing here comes from the debugging interface.
import zlib from 'node:zlib';

const LIMIT = 256 << 20; // A small answer can unpack into a huge one.
const UNPACK = { gzip: zlib.gunzipSync, 'x-gzip': zlib.gunzipSync, deflate: b => { try { return zlib.inflateSync(b, { maxOutputLength: LIMIT }); } catch { return zlib.inflateRawSync(b, { maxOutputLength: LIMIT }); } }, br: zlib.brotliDecompressSync, zstd: zlib.zstdDecompressSync };
const lines = text => (text ?? '').split('\n').filter(Boolean).map(l => { const i = l.indexOf(': '); return [l.slice(0, i), l.slice(i + 2)]; });

class Body {
  parts = []; size = 0; whole = true;
  add(offset, bytes) { if (offset !== this.size) this.whole = false; this.parts.push(Buffer.from(bytes)); this.size = offset + bytes.length; }
  end(total) { if (total !== this.size) this.whole = false; }
}

export class Wire {
  #open = new Map();
  // Returns the finished requests among these records. Each has one hop per redirect; only the last one has a body.
  feed(records) {
    const done = [];
    for (const { kind, time, fields: f } of records) {
      if (!kind.startsWith('Network')) continue;
      let r = this.#open.get(f.task);
      if (!r) this.#open.set(f.task, r = { hops: [], sent: new Body(), got: new Body(), encoding: [] });
      const hop = r.hops.at(-1);
      if (kind === 'NetworkRequest' && f.url !== undefined) { r.id ??= f.request; r.process = f.process; r.hops.push({ url: f.url, at: time }); }
      else if (kind === 'NetworkRequest') { if (hop) Object.assign(hop, { method: f.method, sent: lines(f.headers) }); }
      else if (kind === 'NetworkResponse' && f.encoding !== undefined) r.encoding = f.encoding.split(',').filter(Boolean);
      else if (kind === 'NetworkResponse') { if (hop) Object.assign(hop, { status: f.result, cached: !!f.flags, got: lines(f.headers) }); }
      else if (kind === 'NetworkData') (f.flags ? r.sent : r.got).add(f.offset, f.value);
      else if (kind === 'NetworkEnd') { this.#open.delete(f.task); r.got.end(f.total); r.sent.end(f.count); done.push(finish(r, f.result, time)); }
    }
    return done;
  }
  // Requests that were still running when the recording ended. Their bodies may be cut.
  rest() { const all = [...this.#open.values()].map(r => { r.got.whole = false; return finish(r); }); this.#open.clear(); return all; }
}

function finish({ id, process, hops, sent, got, encoding }, error, ended) {
  const out = { id, process, hops, ended, ...(error && { error: -error }), upload: { bytes: Buffer.concat(sent.parts), whole: sent.whole } };
  let bytes = Buffer.concat(got.parts), packed = '';
  // Packed bytes with a hole cannot be unpacked, so they are kept as they are and say so.
  if (encoding.length) try { if (!got.whole) throw new Error('incomplete'); for (const e of encoding) { if (!UNPACK[e]) throw new Error('unknown'); bytes = UNPACK[e](bytes, { maxOutputLength: LIMIT }); } } catch { bytes = Buffer.concat(got.parts); packed = encoding.join(','); }
  return { ...out, body: { bytes, whole: got.whole, ...(packed && { packed }) } };
}
