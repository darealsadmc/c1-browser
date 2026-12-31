// What is different since the last time a page was opened. Only names and digests are kept, never a value.
import { md5 } from './digests.js';

const MOST_SITES = 200;
const NO_READING = new Set(['Page events', 'Page building', 'Packing']);
export const MOST_NAMES = 400;

const nameOf = (url) => {
  try {
    const u = new URL(url);
    return u.protocol.startsWith('http') ? `${u.host}${u.pathname}` : '';
  } catch {
    return '';
  }
};
const LISTS = ['hosts', 'readings', 'cookies'];

// Names behind the first MOST_NAMES are kept as { n, sum }: how many, and the sum of a number made of each. So two
// lists can be told to be the same or not, though not in what. The order of the names is that of the alphabet.
const RANGE = 2 ** 48;
const sumOf = (names) =>
  names.reduce((sum, name) => (sum + parseInt(md5(new TextEncoder().encode(name)).slice(0, 12), 16)) % RANGE, 0);

// `scripts` are [address, digest of the text]. `more` has what is left of a list that is cut.
export function summary(items, scripts, at) {
  const all = (kind, of) => [
    ...new Set(
      items
        .filter((i) => i.kind === kind && !i.world)
        .map(of)
        .filter(Boolean),
    ),
  ];
  const texts = {};
  for (const [url, digest] of scripts) if (nameOf(url)) (texts[nameOf(url)] ??= new Set()).add(digest);
  const names = {
    hosts: all('send', (i) => nameOf(i.url).split('/')[0]),
    readings: all('take', (i) => (NO_READING.has(i.group) ? '' : i.name)),
    cookies: all('store', (i) => i.name),
    scripts: Object.keys(texts),
  };
  const out = { at };
  const more = {};
  for (const [list, found] of Object.entries(names)) {
    found.sort();
    const [first, rest] = [found.slice(0, MOST_NAMES), found.slice(MOST_NAMES)];
    const digests = (kept) => Object.fromEntries(kept.map((name) => [name, [...texts[name]].sort().slice(0, 20)]));
    out[list] = list === 'scripts' ? digests(first) : first;
    if (rest.length) more[list] = { n: rest.length, sum: sumOf(list === 'scripts' ? saidOf(digests(rest)) : rest) };
  }
  return { ...out, ...(Object.keys(more).length && { more }) };
}

const saidOf = (scripts) => Object.entries(scripts).map(([name, digests]) => `${name} ${digests}`);
const namesIn = (sum, list) => (list === 'scripts' ? Object.keys(sum.scripts) : sum[list]);
// Whether the names behind `last` are others, or the texts of scripts: those that were kept and those that were not.
function isOtherBehind(last, before, now, list) {
  const [a, b] = [before, now].map((sum) => {
    const { n = 0, sum: rest = 0 } = sum.more?.[list] ?? {};
    const behind = namesIn(sum, list).filter((name) => name > last);
    const said =
      list === 'scripts' ? saidOf(Object.fromEntries(behind.map((name) => [name, sum.scripts[name]]))) : behind;
    return `${said.length + n} ${(sumOf(said) + rest) % RANGE}`;
  });
  return a !== b;
}

/**
 * { since, hosts, readings, cookies, scripts: { added, gone, changed }, same }. Of lists that were cut only the names
 * up to where both are complete are in `added` and `gone`. `others` has the lists with other names behind that.
 */
export function compare(before, now) {
  const out = { since: before.at };
  const others = [];
  for (const list of [...LISTS, 'scripts']) {
    let [old, here] = [namesIn(before, list), namesIn(now, list)];
    const ends = [before, now].filter((sum) => sum.more?.[list]).map((sum) => namesIn(sum, list).at(-1));
    if (ends.length) {
      const last = ends.sort()[0];
      if (isOtherBehind(last, before, now, list)) others.push(list);
      [old, here] = [old, here].map((names) => names.filter((name) => name <= last));
    }
    const [known, seen] = [new Set(old), new Set(here)];
    out[list] = { added: here.filter((name) => !known.has(name)), gone: old.filter((name) => !seen.has(name)) };
    if (list === 'scripts')
      out.scripts.changed = here.filter(
        (n) => known.has(n) && !now.scripts[n].some((d) => before.scripts[n].includes(d)),
      );
  }
  out.same = !others.length && [...LISTS, 'scripts'].every((k) => Object.values(out[k]).every((l) => !l.length));
  return { ...out, ...(others.length && { others }) };
}

// Remembers the last two visits of each page in something like localStorage.
export class Visits {
  #store;
  constructor(store) {
    this.#store = store;
  }
  static key(url) {
    return `visit ${nameOf(url)}`;
  }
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
    const keys = Object.keys(this.#store).filter((k) => k.startsWith('visit '));
    if (keys.length >= MOST_SITES && !keys.includes(key))
      this.#store.removeItem(keys.map((k) => [this.#read(k).now?.at ?? 0, k]).sort((a, b) => a[0] - b[0])[0][1]);
    try {
      this.#store.setItem(key, JSON.stringify({ visit, now: sum, before }));
    } catch {} // Full. The comparison still works, it is only not remembered.
    return before && compare(before, sum);
  }
  forget() {
    for (const key of Object.keys(this.#store)) if (key.startsWith('visit ')) this.#store.removeItem(key);
  }
}
