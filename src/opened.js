// Opens a recording to ask questions about it: a file, a folder of parts, or the one that belongs to a saved session.
import fs from 'node:fs';
import path from 'node:path';
import { Batches } from './batches.js';
import { buildOf } from './build.js';
import { EventNumbers } from './event-numbers.js';
import { LIVE, Running } from './running.js';
import { Session } from './session.js';

const PIECE = 8 << 20;
const PART = /^c1-(\d{8}-\d{6}-\d{3})-\d{5}\.c1rec$/;
// More than the sidebar may use, because here nobody is browsing at the same time.
const ROOM = { bodies: 500 << 20, values: 300 << 20 };
const KEPT = 2; // Recordings a harness keeps open. The second one is there to compare with.

// The recordings in a folder the browser records into, oldest first: name -> its files.
export function partsIn(folder) {
  const all = new Map();
  if (!fs.existsSync(folder)) return all;
  for (const file of fs.readdirSync(folder).sort()) {
    const name = PART.exec(file)?.[1];
    if (name) all.set(name, [...(all.get(name) ?? []), path.join(folder, file)]);
  }
  return all;
}

// Where the recording of a saved session is kept: one file, or a folder when it has several parts.
export const placeOf = (store, instance) => path.join(store.dir, 'recordings', String(instance));
export function filesOf(store, instance) {
  const place = placeOf(store, instance);
  if (fs.existsSync(`${place}.c1rec`)) return [`${place}.c1rec`];
  return [...partsIn(place).values()].flat();
}

function filesIn(folder) {
  const recordings = [...partsIn(folder)];
  if (recordings.length) return { files: recordings.at(-1)[1], older: recordings.slice(0, -1).map(([name]) => name) };
  const single = fs.readdirSync(folder).filter((f) => f.endsWith('.c1rec'));
  if (single.length !== 1) throw new Error(`This folder has ${single.length || 'no'} recordings; name one file`);
  return { files: [path.join(folder, single[0])] };
}

// `source` is the number of a saved session, the name of a recording made by "browse", or a path.
export function findRecording(store, source) {
  const name = String(source);
  if (/^\d+$/.test(name)) {
    const instance = store.instance(Number(name));
    const files = filesOf(store, instance.id);
    if (!files.length) {
      throw new Error(`Instance ${name} has no recording of the engine, so it holds no readings. Use show or search`);
    }
    return { files, instance: instance.id };
  }
  const browsed = partsIn(path.join(store.dir, 'recordings')).get(name);
  if (browsed) return { files: browsed };
  // An address of another computer would make Windows log in there, and a page may have suggested it.
  if (/^[\\/]{2}/.test(name)) throw new Error('A recording must be on this computer');
  if (!fs.existsSync(name))
    throw new Error(`No recording ${name}. recordings lists what there is; "live" is the open browser`);
  return fs.statSync(name).isDirectory() ? filesIn(name) : { files: [name] };
}

function readInto(session, files) {
  const batches = new Batches();
  for (const [n, file] of files.entries()) {
    if (n) session.nextPart();
    const fd = fs.openSync(file);
    try {
      for (;;) {
        const piece = Buffer.alloc(PIECE);
        const size = fs.readSync(fd, piece, 0, PIECE, null);
        if (!size) break;
        for (const batch of batches.add(piece.subarray(0, size))) session.feed(batch);
      }
      session.feed(batches.end());
    } finally {
      fs.closeSync(fd);
    }
  }
  session.end();
  return session;
}

export function openRecording(store, source, hidden = []) {
  const { files, instance, older } = findRecording(store, source);
  const build = instance === undefined ? {} : buildOf(store.instance(instance));
  const session = readInto(new Session({ room: ROOM, hidden, places: true }), files);
  const first = session.items.reduce((n, i) => Math.min(n, i.at), Infinity);
  const begun = instance === undefined ? first : Date.parse(store.instance(instance).started);
  return answersOf({ store, name: String(source), session, files, instance, older, begun, build });
}

// What the questions need of a recording, wherever it is. `live` is set for one that is still being written.
function answersOf({ store, name, session, files, instance, older, begun, live, build }) {
  const numbers = instance === undefined ? null : new EventNumbers(store, instance, session);
  return {
    name,
    session,
    files,
    instance,
    older,
    live,
    build, // In which browser it was made, as far as that is known: build.js
    started: Number.isFinite(begun) ? begun : 0, // Times are told from here, for a saved session as "events" does it
    pages: [...session.pages.values()],
    // A saved session has numbers for its events that every other command understands. A file has only its own.
    eventOf: (item) => (numbers ? numbers.of(item) : item.id),
    scriptOf: (script) => (numbers ? numbers.script(script) : { script: script.id + 1 }),
    itemOf(event) {
      const item = numbers ? numbers.item(event) : session.items[event - 1];
      if (!item) throw new Error(`${numbers ? `Instance ${instance}` : 'This recording'} has no event ${event}`);
      if (item.veiled) throw new Error(GONE);
      return item;
    },
    // For a question about time a hidden event is a moment like any other: { id, at }.
    momentOf(event) {
      const item = numbers ? numbers.item(event) : session.items[event - 1];
      return item ? { id: item.id, at: item.at } : this.itemOf(event);
    },
  };
}

/** Of a hidden event or script. Which of the two it is, is not said. */
export const GONE =
  'This is of a site the person has hidden from agents, or of a private window, which agents never see';

// Opening takes a second or more, and questions come in rows. `open.running` tells about the open browser without
// failing when there is none.
//
// `hidden()` are the sites whose doings are left out.
export function opener(store, hidden = () => []) {
  const kept = new Map();
  let without = [];
  let running;
  const begin = (sites) => {
    without = sites;
    kept.clear();
    running = new Running(store, () => new Session({ room: ROOM, hidden: sites, places: true }));
  };
  begin(hidden());
  const refresh = () => {
    const sites = hidden();
    if (sites.join() !== without.join()) begin(sites);
  };
  const keyOf = (source) => {
    const { files, instance } = findRecording(store, source);
    const sizes = files.map((f) => [f, fs.statSync(f).size, fs.statSync(f).mtimeMs]);
    return JSON.stringify([instance, sizes]);
  };
  const open = (source) => {
    refresh();
    if (String(source) === LIVE) return answersOf({ store, name: LIVE, ...running.look() });
    const key = keyOf(source);
    const opened = kept.get(key) ?? openRecording(store, source, without);
    kept.delete(key);
    kept.set(key, opened);
    if (kept.size > KEPT) kept.delete(kept.keys().next().value);
    return opened;
  };
  open.running = () => running.state();
  /** The same, but only when it was opened already, so it takes no time. */
  open.known = (source) => {
    refresh();
    return String(source) === LIVE ? open(LIVE) : kept.get(keyOf(source));
  };
  return open;
}
