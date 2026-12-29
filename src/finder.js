// What the search box finds in a recording: requests, scripts, functions by their name in the code, APIs and cookies.
// The names in the code are collected once for each text, a script at a time, so that other work has its turn.
import { codeName, failure, givenNames, givenTo, host, reading } from './names.js';
import { tokenize } from './tokens.js';

const EACH = 8; // Rows of a kind
const LARGEST = 8_000_000; // Letters of a script that is read for its functions

// How well a text fits: 0 not at all, and more the earlier and the more exactly every word stands in it.
export function fitOf(text, words) {
  const low = text.toLowerCase();
  let sum = 0;
  for (const word of words) {
    const at = low.indexOf(word);
    if (at < 0) return 0;
    const isStart = at === 0 || /[^a-z0-9]/.test(low[at - 1]) || /[a-z][A-Z]/.test(text.slice(at - 1, at + 1));
    sum += low === word ? 8 : at === 0 ? 4 : isStart ? 2 : 1;
  }
  return sum + 1 / (1 + low.length);
}
export const wordsOf = (text) => text.toLowerCase().split(/\s+/).filter(Boolean);

// The best of a list, and how many fit. `textOf` gives what is searched in one of them.
export function best(list, words, textOf, limit = EACH) {
  const fitting = [];
  for (const one of list) {
    const fit = fitOf(textOf(one), words);
    if (fit) fitting.push({ one, fit });
  }
  const first = fitting.sort((a, b) => b.fit - a.fit).slice(0, limit);
  return { total: fitting.length, rows: first.map((f) => f.one) };
}

export class Finder {
  #session;
  #functions = new Map(); // Text of a script -> its functions [{ name, at }], those without a name as well
  constructor(session) {
    this.#session = session;
  }

  // page: only this one. pause: see turns() in src/search.js. Gives [{ kind, total, rows: [{ id, name, about }] }], in
  // which a function has the `id` of its script and its `offset` in it.
  async find(text, { page, pause = () => undefined } = {}) {
    const words = wordsOf(text);
    if (!words.length) return [];
    const isMine = (one) => !one.own && !one.world && !one.veiled && (page === undefined || one.page === page);
    const items = this.#session.items.filter((i) => i && isMine(i));
    const scripts = this.#session.scripts.filter(isMine);
    const functions = await this.#functionsIn(scripts, pause);
    const group = (kind, list, textOf, row) => {
      const { total, rows } = best(list, words, textOf);
      return { kind, total, rows: rows.map(row) };
    };
    const sends = items.filter((i) => i.kind === 'send');
    const readings = onePerName(items.filter((i) => i.kind === 'take'), reading); // prettier-ignore
    const cookies = onePerName(items.filter((i) => i.kind === 'store'), (i) => `${i.name} ${i.domain}`); // prettier-ignore
    return [
      group('request', sends, (i) => `${i.method} ${i.url}`, (i) => ({ id: i.id, name: `${i.method} ${pathOf(i.url)}`, about: `${host(i.url)}  ${failure(i) ?? i.status ?? ''}`.trim() })),
      group('script', scripts, (s) => codeName(s).join(' '), (s) => ({ id: s.id, name: codeName(s)[0], about: codeName(s)[1] })),
      group('function', functions, (f) => `${f.given ?? ''} ${f.name}`.trim(), (f) => ({ id: f.script.id, offset: f.at, name: f.given ?? f.name, about: [f.given && (f.name || '(anonymous)'), codeName(f.script)[0]].filter(Boolean).join('  ') })),
      group('API', readings, reading, (i) => ({ id: i.id, name: reading(i), about: i.group })),
      group('cookie', cookies, (i) => `${i.name} ${i.domain}`, (i) => ({ id: i.id, name: i.name, about: i.domain })),
    ].filter((g) => g.total); // prettier-ignore
  }

  // The same text compiled several times counts once.
  async #functionsIn(scripts, pause) {
    const out = [];
    const seen = new Set();
    for (const script of scripts) {
      const { source } = script;
      if (typeof source !== 'string' || source.length > LARGEST || seen.has(source)) continue;
      seen.add(source);
      if (!this.#functions.has(source)) {
        this.#functions.set(source, namesIn(source));
        await pause();
      }
      // A name somebody gave is found, and so is the one in the file behind it.
      const hasGiven = givenNames().size > 0;
      for (const { name, at } of this.#functions.get(source)) {
        const given = hasGiven ? givenTo(script.id, at) : undefined;
        if (name || given) out.push({ name, given, at, script });
      }
    }
    return out;
  }
}

function namesIn(source) {
  return tokenize(source).functions.map(({ name = '', at }) => ({ name, at }));
}
function pathOf(url) {
  const { host: isWhole, pathname, search } = URL.parse(url) ?? {};
  return (isWhole ? pathname + search : url).slice(0, 300);
}
function onePerName(items, nameOf) {
  const out = new Map();
  for (const item of items) if (!out.has(nameOf(item))) out.set(nameOf(item), item);
  return [...out.values()];
}
