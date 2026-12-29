// The C1 browser that is open now, and what it has recorded so far. Only new bytes are read for each question. Nothing
// in its profile is ever changed or locked: files are opened for reading, for as long as one read takes.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Batches, PIECE_MS } from './batches.js';
import { knownBuild, versionOf } from './build.js';
import { readRights } from './rights.js';

export const LIVE = 'live';
const PART = /^c1-(\d{8}-\d{6}-\d{3})-(\d{5})\.c1rec$/;
const PIECE = 8 << 20;
const SETTLED = 1000; // The browser writes 20 times a second, so nothing older than this is still on its way,
const STILL = 150; // unless it writes at this moment: then the file grows within so many milliseconds.
const EARLY = 2000; // The clock of a file system can be a little behind.

const statOf = (file) => fs.statSync(file, { throwIfNoEntry: false });

// C1.exe uses data\profile beside this tool. C1_PROFILE names another one.
export const profileOf = (store) => process.env.C1_PROFILE ?? path.join(store.dir, 'profile');

// When the browser with this profile started, or undefined when none is running. Chromium holds this file open for as
// long as it runs, and Windows removes it with the process, also after a crash. Only a power cut can leave it.
export function runningSince(profile) {
  const lock = statOf(path.join(profile, 'lockfile'));
  const computerStarted = Date.now() - os.uptime() * 1000;
  return lock && lock.mtimeMs > computerStarted - EARLY ? lock.mtimeMs : undefined;
}

// "20270115-080000-123", in UTC
function dateOf(name) {
  const [, y, m, d, hour, minute, second, ms] = /^(....)(..)(..)-(..)(..)(..)-(...)$/.exec(name);
  return Date.UTC(y, m - 1, d, hour, minute, second, ms);
}

// The parts of the recording this browser is writing, oldest first. A crash leaves the parts of an earlier browser
// behind, and one that does not record never removes them, so only a recording as young as the browser is its own.
function partsSince(folders, since) {
  const all = folders.flatMap((folder) =>
    (statOf(folder)?.isDirectory() ? fs.readdirSync(folder) : []).flatMap((file) => {
      const [, name, number] = PART.exec(file) ?? [];
      return name && dateOf(name) >= since - EARLY
        ? [{ name, number: Number(number), file: path.join(folder, file) }]
        : [];
    }),
  );
  const newest = all.reduce((best, p) => (p.name > best ? p.name : best), '');
  return { name: newest, parts: all.filter((p) => p.name === newest).sort((a, b) => a.number - b.number) };
}

export class Running {
  #store;
  #newSession;
  #name;
  #session;
  #number = 0; // Of the part being read
  #offset = 0;
  #read = 0;
  #gaps = [];
  #batches;
  #grew = 0; // When something new was read last
  constructor(store, newSession) {
    this.#store = store;
    this.#newSession = newSession;
  }

  // { since, name, parts }, without reading what was recorded. `since` is undefined when no browser is running, `name`
  // when it does not record.
  state() {
    const profile = profileOf(this.#store);
    if (readRights(profile).level === 'off') {
      throw new Error('The person has turned agents off in this browser. They can change that in C1 under Agents');
    }
    const since = runningSince(profile);
    if (since === undefined) return { parts: [] };
    // "browse" records into the store instead of the profile.
    const folders = [path.join(profile, 'C1 session'), path.join(this.#store.dir, 'recordings')];
    const { name, parts } = partsSince(folders, since);
    return name ? { since, name, parts, profile } : { since, parts };
  }

  // Everything up to this moment.
  look() {
    const { since, name, parts, profile } = this.state();
    if (since === undefined) {
      this.#forget();
      throw new Error(
        'No C1 browser is running. Start C1, or name a saved recording. C1_PROFILE chooses another profile',
      );
    }
    if (!name) throw new Error('C1 is running, but it does not record: it was started without its recorder');
    if (name !== this.#name) this.#begin(name, parts[0].number);
    this.#readParts(parts);
    if (this.#isOld()) this.#settle();
    return {
      session: this.#session,
      begun: dateOf(name),
      build: knownBuild({ brave: versionOf(profile) }),
      files: parts.map((p) => p.file),
      live: { name, since, read: this.#read, parts: parts.length, gaps: this.#gaps },
    };
  }

  #readParts(parts) {
    for (const part of parts) if (part.number >= this.#number) this.#readPart(part);
  }
  #forget() {
    this.#name = this.#session = undefined;
  }
  #begin(name, first) {
    this.#name = name;
    this.#session = this.#newSession();
    this.#batches = new Batches();
    this.#number = first;
    this.#offset = 0;
    this.#read = 0;
    this.#gaps =
      first > 1 ? [`${first - 1} older parts were already removed to save room, so the beginning is missing`] : [];
  }

  // The browser only begins a part when it has written the one before to its end.
  #readPart({ number, file }) {
    if (number !== this.#number) {
      const missed = number - this.#number - 1;
      if (missed) this.#gaps.push(`${missed} parts were removed before they were read`);
      this.#session.feed(this.#batches.end());
      this.#session.nextPart();
      this.#number = number;
      this.#offset = 0;
    }
    let fd;
    try {
      fd = fs.openSync(file, 'r');
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
      this.#gaps.push('A part was removed before it was read');
      return;
    }
    try {
      this.#readNew(fd);
    } finally {
      fs.closeSync(fd);
    }
  }
  #readNew(fd) {
    // No further than it was at the start, so a busy browser cannot keep this going.
    const { size } = fs.fstatSync(fd);
    while (this.#offset < size) {
      const piece = Buffer.alloc(Math.min(PIECE, size - this.#offset));
      const got = fs.readSync(fd, piece, 0, piece.length, this.#offset);
      if (!got) return;
      this.#offset += got;
      this.#read += got;
      this.#grew = performance.now();
      for (const batch of this.#batches.add(piece.subarray(0, got))) this.#session.feed(batch);
    }
  }
  // The last quarter of a second waits for the rest of its piece, unless the page has fallen silent.
  #isOld() {
    const { newest } = this.#batches;
    if (newest === undefined) return false;
    // Until the first piece is read only the name of the file tells the date, and that is when the piece began.
    const date = this.#session.dateAt(newest / 1e6) ?? dateOf(this.#name) + PIECE_MS;
    return Math.abs(Date.now() - date) >= SETTLED;
  }
  // Old records can also mean that the browser is behind with writing. Then a page may still come that is around what
  // was read already (ahead.js), so the end counts as reached only when the file stands still.
  #settle() {
    const since = performance.now() - this.#grew;
    if (since < STILL) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, STILL - since);
      const before = this.#read;
      this.#readParts(this.state().parts);
      if (this.#read !== before) return;
    }
    this.#session.feed(this.#batches.quiet() ?? Buffer.alloc(0), true);
  }
}
