// Hosts, scripts and functions that a person pinned or muted, remembered for each site on this computer. Both are
// written as words of the filter, so whatever obeys the filter obeys them too.
import { quoted } from './filter.js';

const KEY = 'c1 sources';
const MOST = 40; // Of each list
export const KINDS = { host: 'host', script: 'src', function: 'func' }; // Kind -> its field in filter.js

const isSource = (s) => s && s.kind in KINDS && typeof s.value === 'string' && s.value !== '';
const sameAs = (a) => (b) => a.kind === b.kind && a.value === b.value;
const listOf = (all) => (Array.isArray(all) ? all.filter(isSource) : []).slice(0, MOST);

/** The word that leaves only this source. `-is` is for the whole text, letter by letter: `T` is not `t`. */
export const termFor = ({ kind, value }) => `${KINDS[kind]}-is:${quoted(value)}`;

/** What an event comes from: [{ kind, value }]. A function is its name and the address of its script. */
export function sourcesOf(item) {
  const { url, fn } = item.who ?? {};
  const host = item.kind === 'send' ? URL.parse(item.url)?.host : undefined;
  return [
    { kind: 'host', value: host },
    { kind: 'script', value: url },
    { kind: 'function', value: fn && url && `${fn} ${url}` },
  ].filter(isSource);
}

export class Sources {
  #store;
  #all = {}; // site -> { pinned, muted }
  constructor(store) {
    this.#store = store;
    try {
      for (const [site, { pinned, muted }] of Object.entries(JSON.parse(store.getItem(KEY)) ?? {}))
        this.#all[site] = { pinned: listOf(pinned), muted: listOf(muted) };
    } catch {
      this.#all = {}; // Written by another version, or by nobody
    }
  }

  of(site) {
    return Object.hasOwn(this.#all, site) ? this.#all[site] : { pinned: [], muted: [] };
  }
  /** Puts a source into the list `pinned` or `muted` of a site, or takes it out. It is never in both. */
  toggle(site, list, source) {
    const now = this.of(site);
    const others = (all) => all.filter((s) => !sameAs(source)(s));
    const isThere = now[list].some(sameAs(source));
    const next = { pinned: others(now.pinned), muted: others(now.muted) };
    if (!isThere) next[list] = [...next[list], source].slice(-MOST);
    this.#all = { ...this.#all, [site]: next };
    if (!next.pinned.length && !next.muted.length) delete this.#all[site];
    this.#store.setItem(KEY, JSON.stringify(this.#all));
  }
  /** What the filter needs beside what a person typed. */
  hiding(site) {
    return this.of(site).muted.map((s) => `-${termFor(s)}`);
  }
}
