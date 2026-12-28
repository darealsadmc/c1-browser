// What is different since the last time a page was opened. Only names and digests are kept, never a value.
const MOST_SITES = 200;
export const MOST_NAMES = 400;

const nameOf = url => {
  try {
    const u = new URL(url);
    return u.protocol.startsWith('http') ? `${u.host}${u.pathname}` : '';
  } catch {
    return '';
  }
};
const LISTS = ['hosts', 'readings', 'cookies'];

// `scripts` are [address, digest of the text].
export function summary(items, scripts, at) {
  const names = (kind, of) => [...new Set(items.filter(i => i.kind === kind && !i.world).map(of).filter(Boolean))].sort().slice(0, MOST_NAMES);
  const texts = {};
  for (const [url, digest] of scripts) if (nameOf(url)) (texts[nameOf(url)] ??= new Set()).add(digest);
  return {
    at, scripts: Object.fromEntries(Object.entries(texts).slice(0, MOST_NAMES).map(([n, all]) => [n, [...all].sort().slice(0, 20)])),
    hosts: names('send', i => nameOf(i.url).split('/')[0]), readings: names('take', i => (i.group === 'Page events' || i.group === 'Packing' ? '' : i.name)), cookies: names('store', i => i.name),
  };
}

export function compare(before, now) {
  const out = { since: before.at };
  for (const list of LISTS) out[list] = { added: now[list].filter(n => !before[list].includes(n)), gone: before[list].filter(n => !now[list].includes(n)) };
  const [old, here] = [Object.keys(before.scripts), Object.keys(now.scripts)];
  out.scripts = { added: here.filter(n => !(n in before.scripts)), gone: old.filter(n => !(n in now.scripts)), changed: here.filter(n => n in before.scripts && !now.scripts[n].some(d => before.scripts[n].includes(d))) };
  out.same = [...LISTS, 'scripts'].every(k => Object.values(out[k]).every(l => !l.length));
  return out;
}

// Remembers the last two visits of each page in something like localStorage.
export class Visits {
  #store;
  constructor(store) { this.#store = store; }
  static key(url) { return `visit ${nameOf(url)}`; }
  #read(key) {
    try {
      return JSON.parse(this.#store.getItem(key)) ?? {};
    } catch {
      return {};
    }
  }
  // `visit` names this one, so that a growing summary replaces itself and not the one before it.
  note(url, visit, sum) {
    const key = Visits.key(url);
    const kept = this.#read(key);
    const before = kept.visit === visit ? kept.before : kept.now;
    const keys = Object.keys(this.#store).filter(k => k.startsWith('visit '));
    if (keys.length >= MOST_SITES && !keys.includes(key)) this.#store.removeItem(keys.map(k => [this.#read(k).now?.at ?? 0, k]).sort((a, b) => a[0] - b[0])[0][1]);
    try {
      this.#store.setItem(key, JSON.stringify({ visit, now: sum, before }));
    } catch {} // Full. The comparison still works, it is only not remembered.
    return before && compare(before, sum);
  }
  forget() { for (const key of Object.keys(this.#store)) if (key.startsWith('visit ')) this.#store.removeItem(key); }
}
