// Asks the session of the core and the one in src/session.js for everything they say about the same recordings, and
// compares it piece by piece.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Batches } from '../src/batches.js';
import { PRIVATE } from '../src/hidden-places.js';
import { Session } from '../src/session.js';
import { saysOf } from './built-core.js';

export const WHOLE = 1 << 30;
const DATE = 1_798_900_000_000;
const ROOM = { bodies: 500 << 20, values: 300 << 20 };

// Values in a form in which nothing looks like something else
const plain = (v) => {
  if (Buffer.isBuffer(v)) return { bytes: v.toString('hex') };
  if (typeof v === 'bigint') return { big: String(v) };
  const isOdd = typeof v === 'number' && (!Number.isFinite(v) || Object.is(v, -0));
  return isOdd ? { double: Object.is(v, -0) ? '-0' : String(v) } : v;
};
function shape(v) {
  const one = plain(v);
  if (one !== v || v === null || typeof v !== 'object') return one;
  if (Array.isArray(v)) return v.map((x) => shape(x) ?? null);
  if (v.url === '' && Object.keys(v).length === 1) return {};
  const out = {};
  for (const name of Object.keys(v).sort()) if (v[name] !== undefined) out[name] = shape(v[name]);
  const isPlace = out.line !== undefined && out.column !== undefined && 'url' in out && !out.kind;
  return isPlace && out.fn === undefined ? sorted({ ...out, fn: '' }) : out;
}
const shapedItem = ({ rules, ...item }) => {
  // JavaScript writes these into some events that are left out. Here nothing is added to one.
  if (item.veiled) for (const name of ['sent', 'page']) delete item[name];
  delete item.wanted; // Only for finding who asked
  // The browser always writes a name. Without one JavaScript says "undefined".
  if (item.kind === 'message' && item.name === undefined) {
    item.name = '';
    item.why = item.why.map((w, n) => (n ? w : { ...w, what: w.what.replace(/undefined$/, '') }));
  }
  return shape({ ...item, rules: rules && Object.entries(rules) });
};
const shapedRaw = ({ value, kind, args, kinds }) => shape({ value, kind, args: args ?? [], kinds: kinds ?? [] });
const byId = (map, shaped) => [...map].sort(([a], [b]) => a - b).map(([id, one]) => [id, shaped(one)]);
// The words after this are those of the JavaScript engine.
const words = (problem) => problem.replace(/(was not understood: ).*/s, '$1');

function saidByJavaScript({ files, piece, hidden, room }) {
  const all = new Session({ room: room === undefined ? ROOM : { bodies: room, values: room }, hidden, places: true });
  const batches = new Batches();
  const changed = [];
  const keep = (items) => items.length && changed.push([...new Set(items.map(({ id }) => id))]);
  const now = Date.now;
  Date.now = () => DATE;
  try {
    for (const [n, bytes] of files.entries()) {
      if (n) all.nextPart();
      for (let at = 0; at < bytes.length; at += piece)
        for (const batch of batches.add(bytes.subarray(at, at + piece))) keep(all.feed(batch));
      keep(all.feed(batches.end()));
    }
    changed.push([...new Set(all.end().map(({ id }) => id))]);
  } catch (e) {
    return { error: e.message };
  } finally {
    Date.now = now;
  }
  const { unasked, leftPrivate: left, justBefore, dropped } = all;
  return {
    items: all.items.map(shapedItem),
    changed,
    pages: [...all.pages.values()].map(shape),
    visits: all.visits.map(shape),
    scripts: all.scripts.map(shape),
    totals: all.totals.map(shape),
    finished: all.finished.map(({ id }) => id),
    late: all.late.map(({ id }) => id),
    problems: all.problems.map(words),
    least: [...all.least],
    untold: [...all.untold].map(([process, names]) => [process, [...names]]),
    unknownPlaces: all.unknownPlaces,
    unasked: [unasked.requests, unasked.alone],
    leftPrivate: [left.pages, left.requests, left.cookies],
    justBefore: [justBefore.events, justBefore.scripts],
    dropped: [dropped.bodies, dropped.values],
    now: shape(all.now),
    raws: byId(all.raws, shapedRaw),
    bodies: byId(all.bodies, ({ size }) => size),
  };
}
const sorted = (v) =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(
        Object.keys(v)
          .sort()
          .map((name) => [name, sorted(v[name])]),
      )
    : Array.isArray(v)
      ? v.map(sorted)
      : v;
/** Every site a recording names */
export function sitesIn(files) {
  const all = new Session({ places: true });
  for (const [n, bytes] of files.entries()) {
    if (n) all.nextPart();
    all.feed(bytes);
  }
  all.end();
  return [...all.sites];
}

/** Gives `ask` the cases as questions for c1-compare, whose files are there as long as it runs. */
export function asking(cases, ask) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'sessions-'));
  const written = new Map();
  const nameOf = (bytes) => {
    if (!written.has(bytes)) {
      written.set(bytes, path.join(folder, String(written.size)));
      fs.writeFileSync(written.get(bytes), bytes);
    }
    return written.get(bytes);
  };
  try {
    return ask(
      cases.map(({ files, piece = WHOLE, hidden = [], room }) => ({
        files: files.map(nameOf),
        piece,
        hidden: hidden.filter((site) => site !== PRIVATE),
        private: hidden.includes(PRIVATE),
        date: DATE,
        room,
      })),
    );
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}
function same(rust, script, where) {
  for (const part of new Set([...Object.keys(script), ...Object.keys(rust)])) {
    const [a, b] = [script[part], sorted(rust[part])];
    const [one, other] = [JSON.stringify(a), JSON.stringify(b)];
    if (one === other) continue;
    if (!Array.isArray(a) || !Array.isArray(b))
      assert.fail(`${where}: ${part}\nJavaScript: ${one}\nRust:       ${other}`);
    const at = a.findIndex((x, i) => JSON.stringify(x) !== JSON.stringify(b[i]));
    const near = (list) => JSON.stringify(list[at < 0 ? a.length : at])?.slice(0, 3000);
    const place = `${part}, ${at} of ${a.length} and ${b.length}`;
    assert.fail(`${where}: ${place}\nJavaScript: ${near(a)}\nRust:       ${near(b)}`);
  }
}
/**
 * Each case is { name, files, piece, hidden, room }. Gives how much was compared: events, those that are left out, and
 * how many the core does not know for certain, by what it says.
 */
export function compare(cases) {
  const found = asking(cases, (asked) => saysOf('sessions', asked));
  assert.equal(found.length, cases.length);
  const sums = { cases: cases.length, items: 0, veiled: 0, problems: 0, errors: 0, unsure: {}, kinds: {} };
  for (const [n, { name, files, piece = WHOLE, hidden = [], room }] of cases.entries()) {
    const { unsure, ...rust } = JSON.parse(found[n]);
    if (unsure) {
      sums.unsure[unsure] = (sums.unsure[unsure] ?? 0) + 1;
      continue;
    }
    const script = saidByJavaScript({ files, piece, hidden, room });
    if (rust.problems) rust.problems = rust.problems.map(words);
    same(rust, script, `${name}, by ${piece} bytes, without ${JSON.stringify(hidden)}`);
    sums.errors += script.error ? 1 : 0;
    sums.items += script.items?.length ?? 0;
    sums.problems += script.problems?.length ?? 0;
    for (const { kind, veiled } of script.items ?? []) {
      if (veiled) sums.veiled++;
      else sums.kinds[kind] = (sums.kinds[kind] ?? 0) + 1;
    }
  }
  return sums;
}
