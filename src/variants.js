// Which scripts of a page are the same code compiled again. Sites make code while running, each time with other names,
// numbers or keys in it: the text differs, the order of its tokens does not. Equal texts are found the same way.
import { KIND, tokenize } from './tokens.js';

const MOST_CHANGED = 0.6; // Share of the letters that may differ
const SHOWN = 60; // Letters of one value
const ROWS = 300;

// A number for the tokens of a text in their order. Signs and keywords count as they are, of all others only the kind.
export function shapeOf(text) {
  const { size, starts, ends, kinds } = tokenize(text);
  let hash = 2166136261;
  const add = (n) => {
    hash = Math.imul(hash ^ n, 16777619);
  };
  for (let n = 0; n < size; n++) {
    add(kinds[n]);
    if (kinds[n] !== KIND.sign && kinds[n] !== KIND.keyword) continue;
    for (let at = starts[n]; at < ends[n]; at++) add(text.charCodeAt(at));
  }
  return `${size}:${hash >>> 0}`;
}

// The tokens in which `text` differs from `first`, when both have the same shape.
function changesOf(first, text) {
  const [a, b] = [tokenize(first), tokenize(text)];
  const changes = new Map();
  for (let n = 0; n < a.size; n++) {
    const value = text.slice(b.starts[n], b.ends[n]);
    if (value.length === a.ends[n] - a.starts[n] && first.startsWith(value, a.starts[n])) continue;
    changes.set(n, { at: b.starts[n], value });
  }
  return { tokens: a, changes };
}
function isNear(first, text) {
  let changed = 0;
  for (const { value } of changesOf(first, text).changes.values()) changed += value.length;
  return changed <= text.length * MOST_CHANGED;
}

// Remembers what it has looked at, because a recording grows while it is open.
export class Variants {
  #groups = new Map(); // page and shape -> families, each { id, text, texts: every different text -> its first script }
  #of = new Map();

  // { family: the first script of the family, text: the first script with this very text }
  of(script) {
    const { id, page, source } = script;
    if (typeof source !== 'string') return { family: id, text: id };
    if (!this.#of.has(id)) this.#of.set(id, this.#find(`${page} ${shapeOf(source)}`, id, source));
    return this.#of.get(id);
  }
  #find(key, id, text) {
    const group = this.#groups.get(key) ?? [];
    this.#groups.set(key, group);
    let family = group.find((f) => f.texts.has(text)) ?? group.find((f) => isNear(f.text, text));
    if (!family) {
      family = { id, text, texts: new Map() };
      group.push(family);
    }
    if (!family.texts.has(text)) family.texts.set(text, id);
    return { family: family.id, text: family.texts.get(text) };
  }
}

// Long values are shown from a little before the first letter that differs.
function shown(values) {
  const [first] = values;
  let same = first.length;
  for (const v of values) {
    let n = 0;
    while (n < same && v[n] === first[n]) n++;
    same = n;
  }
  const from = Math.max(0, values.some((v) => v.length > SHOWN) ? same - 12 : 0);
  const cut = (v) => `${from ? '…' : ''}${v.slice(from, from + SHOWN)}${v.length > from + SHOWN ? '…' : ''}`;
  return { same, values: values.map(cut) };
}

// What changes between texts of one family, in the order of the code:
//   { kind, at: the character in the first text, uses, values: one for each text }
// A name that is another one everywhere is one row, with the number of its uses.
export function differences(texts) {
  const [first, ...rest] = texts;
  const others = rest.map((text) => (text === first ? new Map() : changesOf(first, text).changes));
  const { starts, ends, kinds } = tokenize(first);
  const places = [...new Set(others.flatMap((o) => [...o.keys()]))].sort((a, b) => a - b);
  const rows = new Map();
  for (const n of places) {
    const own = first.slice(starts[n], ends[n]);
    const values = [own, ...others.map((o) => o.get(n)?.value ?? own)];
    const key = JSON.stringify([kinds[n], values.map((v) => (v.length > 1000 ? `${n}` : v))]);
    const row = rows.get(key);
    if (row) row.uses++;
    else rows.set(key, { kind: kinds[n], start: starts[n], uses: 1, all: values });
  }
  const list = [...rows.values()].map(({ kind, start, uses, all }) => {
    const { same, values } = shown(all);
    return { kind, at: start + (values[0].startsWith('…') ? same : 0), uses, values };
  });
  return { rows: list.slice(0, ROWS), total: list.length, tokens: places.length };
}
