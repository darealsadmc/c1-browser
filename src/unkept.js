// Readings that a recording shows but its tape does not hold, so a replay cannot give them back. Brave makes up the
// plugins of a page by the key of its shields, and a replay has another key. What the page read is in both recordings,
// so the two are compared: a replay whose page read something else was not the same, whatever the tape says.
import crypto from 'node:crypto';

/** Interfaces that engine/api_calls.h shows and engine/answers.h does not keep. Their answers are the browser's. */
const UNKEPT = new Set(['Plugin', 'MimeType']);

const digest = ({ value, valueKind = '' }) =>
  crypto
    .createHash('sha256')
    .update(`${valueKind}\0${typeof value}\0`)
    .update(Buffer.isBuffer(value) ? value : String(value))
    .digest('base64url')
    .slice(0, 22);
const keyOf = ({ url, path, worker }) => JSON.stringify([url, path, worker]);

/** Feed it the records of a recording. */
export class UnkeptBook {
  #realms = new Map(); // Place -> { url, path, worker, apis: Map(api -> Set of digests) }
  #workers = new Set();

  add({ kind, process, stream, realm, fields: f }) {
    const thread = `${process}:${stream}`;
    const at = `${thread}:${realm}`;
    if (kind === 'StreamBegin' && f.type === 'worker') this.#workers.add(thread);
    else if (kind === 'RealmBegin' && f.world === undefined) {
      const worker = this.#workers.has(thread);
      this.#realms.set(at, { url: f.url ?? '', path: f.path ?? '', worker, apis: new Map() });
    } else if (kind === 'ApiCall' && UNKEPT.has(f.api) && f.name && f.api !== f.name) this.#read(at, f);
  }
  #read(at, f) {
    const apis = this.#realms.get(at)?.apis;
    if (!apis) return;
    const api = `${f.api}.${f.name}`;
    // Calls that come often are only counted, so what can be compared is which answers there were, and in which order.
    if (!apis.has(api)) apis.set(api, new Set());
    apis.get(api).add(digest(f));
  }

  /** [{ url, path, worker, apis: { api: digests } }] of the pages and workers that read any of these. */
  readings() {
    return [...this.#realms.values()]
      .filter((r) => r.apis.size)
      .map((r) => ({ ...r, apis: Object.fromEntries([...r.apis].map(([api, seen]) => [api, [...seen]])) }));
  }
}

// The nth page of an address belongs to the nth one of the same address.
function numbered(readings) {
  const seen = new Map();
  const out = new Map();
  for (const page of readings) {
    const key = keyOf(page);
    const n = seen.get(key) ?? 0;
    seen.set(key, n + 1);
    out.set(`${n}:${key}`, page);
  }
  return out;
}

/**
 * What the pages of a replay read there and were not told the same: [{ api, url, worker, isCut }]. `isCut`: it was the
 * same as far as the replay came, so for one that was ended early it is no difference.
 * `recorded` and `replayed` are what readings() gave.
 */
export function unlike(recorded, replayed) {
  const [before, after] = [numbered(recorded), numbered(replayed)];
  return [...new Set([...before.keys(), ...after.keys()])].flatMap((key) => {
    const [old, now] = [before.get(key), after.get(key)];
    const { url, worker } = old ?? now;
    const apis = new Set([...Object.keys(old?.apis ?? {}), ...Object.keys(now?.apis ?? {})]);
    return [...apis]
      .filter((api) => old?.apis[api]?.join() !== now?.apis[api]?.join())
      .map((api) => {
        const [then, there] = [old?.apis[api] ?? [], now?.apis[api] ?? []];
        return { api, url, worker, isCut: there.length < then.length && there.every((x, n) => x === then[n]) };
      });
  });
}
/** The names alone, each once. */
export const apisOf = (list) => [...new Set(list.flatMap((x) => x.api ?? Object.keys(x.apis)))].sort();
