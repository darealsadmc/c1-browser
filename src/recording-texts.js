// Every text of a recording that `find` looks at, each once, with the places it stands at. It is collected by asking
// occurrences.js and writing down what it looks through, so that a search over all recordings sees what `find` sees.
import { occurrences } from './occurrences.js';
import { Buffer } from './platform.js';
import { siteInside } from './sites.js';
import { leavesLater, textOf } from './unwrap.js';

const NOTHING = { count: 0, places: [] };
const GROUP_OF = { take: 'readings', send: 'requests', message: 'messages', store: 'cookies', wasm: 'wasm_calls' };
export const LEAST = 3; // Characters. Shorter texts are not kept

/** Collects { text, isBytes, places }, a place being { group, times, isPrivate, event | script | request }. */
class Texts {
  as = 'text';
  #texts = { false: new Map(), true: new Map() };
  sites = new Set();
  /** What the next texts belong to. */
  at(place) {
    this.place = place;
    this.seen = new Set();
  }
  inValue(text) {
    this.#add(String(text), false);
    return undefined;
  }
  placesInBytes(bytes) {
    this.#add(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length).toString('latin1'), true);
    return NOTHING;
  }
  #add(text, isBytes) {
    if (text.length < LEAST || this.seen.has(text)) return;
    this.seen.add(text);
    const kept = this.#texts[isBytes];
    const places = kept.get(text);
    if (!places) {
      kept.set(text, [{ ...this.place, times: 1 }]);
      return;
    }
    // The first place of each sort is enough to go there; the others are counted.
    const { group, isPrivate } = this.place;
    const same = places.find((p) => p.group === group && p.isPrivate === isPrivate);
    if (same) same.times++;
    else places.push({ ...this.place, times: 1 });
  }
  site(url) {
    const site = siteInside(url);
    if (site) this.sites.add(site);
  }
  get all() {
    const of = (isBytes) => [...this.#texts[isBytes]].map(([text, places]) => ({ text, isBytes, places }));
    return { texts: [...of(false), ...of(true)], sites: [...this.sites] };
  }
}

/** Of a recording of the engine, opened by src/opened.js without leaving a site out. */
export async function textsOf(opened) {
  const out = new Texts();
  const { session } = opened;
  for (const { url } of session.pages.values()) out.site(url);
  for (const script of session.scripts) {
    out.site(script.url);
    if (!script.source) continue;
    out.at({ group: 'code', ...opened.scriptOf(script) });
    delete out.place.hash;
    if (typeof script.source === 'string') out.inValue(script.source);
    else out.placesInBytes(script.source);
  }
  for (const item of session.items) {
    const group = GROUP_OF[item.kind];
    if (!group || item.own) continue;
    if (item.kind === 'send') out.site(item.url);
    out.site(item.who?.url);
    const isPrivate = item.kind === 'store' || item.group === 'Storage';
    out.at({ group, event: opened.eventOf(item), ...(isPrivate && { isPrivate }) });
    await occurrences(session, out, { items: [item], scripts: [] });
  }
  return out.all;
}

/** Of a saved session without such a recording: what a capture keeps in the store, and events that were watched. */
export async function textsInStore(store, id) {
  const out = new Texts();
  const opened = async (value) => {
    for (const { text } of await leavesLater(value)) out.inValue(text);
  };
  const body = async (hash) => {
    if (!hash) return;
    const bytes = store.get(hash);
    const text = textOf(bytes);
    if (text === undefined) out.placesInBytes(bytes);
    else await opened(text);
  };
  out.site(store.instance(id).url);
  for (const r of store.all('SELECT * FROM requests WHERE instance=?', id)) {
    out.site(r.url);
    out.at({ group: 'requests', request: r.id });
    out.inValue(r.url ?? '');
    for (const headers of [r.req_headers, r.resp_headers]) {
      for (const [name, value] of Object.entries(JSON.parse(headers ?? '{}'))) {
        out.inValue(name);
        out.inValue(value);
      }
    }
    await body(r.req_body);
    await body(r.resp_body);
  }
  for (const s of store.all('SELECT id, url, hash FROM scripts WHERE instance=?', id)) {
    out.site(s.url);
    out.at({ group: 'code', script: s.id });
    if (s.hash) out.inValue(store.get(s.hash).toString());
  }
  for (const f of store.all('SELECT * FROM frames WHERE instance=?', id)) {
    out.site(f.url);
    out.at({ group: 'messages' });
    await body(f.body);
  }
  for (const e of store.all('SELECT id, data FROM events WHERE instance=?', id)) {
    const { kind, group, page: _, ...said } = JSON.parse(e.data);
    out.at({ group: GROUP_OF[kind] ?? 'readings', event: e.id, ...((kind === 'store' || group === 'Storage') && { isPrivate: true }) }); // prettier-ignore
    out.site(said.url);
    out.site(said.who?.url);
    for (const { text } of await leavesLater(said)) out.inValue(text);
  }
  return out.all;
}
