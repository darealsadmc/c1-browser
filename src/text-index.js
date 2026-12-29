// The texts of all kept recordings, so that a question need not read the recordings again. Long texts are kept once,
// however many recordings have them; short ones lie together in pieces. Everything in it comes from the recordings: the
// file can be deleted at any time and is made again.
import { createHash } from 'node:crypto';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { constants, deflateRawSync, inflateRawSync } from 'node:zlib';
import { bitsOf, mayHold } from './text-bits.js';

const VERSION = 1; // Of what is kept. Another one makes the index again
const LONG = 4096; // Characters of a text that is kept by itself
const PIECE = 1 << 17; // Characters of short texts in one piece
const FAST = { level: constants.Z_BEST_SPEED };

const SCHEMA = `
PRAGMA journal_mode=WAL; PRAGMA busy_timeout=10000; PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS recordings(id INTEGER PRIMARY KEY, name TEXT UNIQUE, stamp TEXT, sites TEXT, failed TEXT);
CREATE TABLE IF NOT EXISTS pieces(id INTEGER PRIMARY KEY, digest TEXT UNIQUE, bits BLOB, body BLOB);
CREATE TABLE IF NOT EXISTS holds(recording INTEGER REFERENCES recordings(id) ON DELETE CASCADE, piece INTEGER REFERENCES pieces(id),
  places TEXT, PRIMARY KEY(recording, piece)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS holds_piece ON holds(piece);`;

const unpacked = (body) => JSON.parse(inflateRawSync(body).toString());

export class TextIndex {
  #file;
  #db;
  constructor(store) {
    this.#file = path.join(store.dir, 'text-index.db');
  }
  get #open() {
    if (this.#db) return this.#db;
    const db = new DatabaseSync(this.#file);
    db.exec(SCHEMA);
    const { user_version: version } = db.prepare('PRAGMA user_version').get();
    if (version !== VERSION) {
      db.exec(`DELETE FROM holds; DELETE FROM recordings; DELETE FROM pieces; PRAGMA user_version=${VERSION}`);
    }
    this.#db = db;
    return db;
  }
  close() {
    this.#db?.close();
    this.#db = undefined;
  }

  /** What is in it: Map name -> { id, stamp, sites, failed }. */
  known() {
    const rows = this.#open.prepare('SELECT * FROM recordings').all();
    return new Map(rows.map(({ name, sites, ...r }) => [name, { ...r, sites: JSON.parse(sites) }]));
  }

  /**
   * Keeps one recording, in place of what was known under this name. `texts` are { text, isBytes, places }, each text
   * once; in bytes every character is one byte. `places` is any JSON and comes back with a hit.
   */
  add(name, stamp, { texts = [], sites = [], failed = null }) {
    const pieces = [];
    const short = { false: [], true: [] };
    const sizes = { false: 0, true: 0 };
    const flush = (isBytes) => {
      if (short[isBytes].length) pieces.push(pieceOf(short[isBytes], isBytes));
      [short[isBytes], sizes[isBytes]] = [[], 0];
    };
    for (const { text, isBytes = false, places } of texts) {
      if (text.length >= LONG) pieces.push(pieceOf([{ text, places }], isBytes));
      else {
        short[isBytes].push({ text, places });
        sizes[isBytes] += text.length;
        if (sizes[isBytes] > PIECE) flush(isBytes);
      }
    }
    flush(false);
    flush(true);
    this.#transaction((db) => {
      this.#forget(db, name);
      const put = db.prepare('INSERT INTO recordings(name, stamp, sites, failed) VALUES(?,?,?,?)');
      const { lastInsertRowid: recording } = put.run(name, stamp, JSON.stringify(sites), failed);
      const hold = db.prepare('INSERT INTO holds VALUES(?,?,?)');
      const find = db.prepare('SELECT id FROM pieces WHERE digest=?');
      const insert = db.prepare('INSERT INTO pieces(digest, bits, body) VALUES(?,?,?)');
      for (const { digest, bits, body, places } of pieces) {
        const id = find.get(digest)?.id ?? insert.run(digest, bits, body).lastInsertRowid;
        hold.run(recording, id, JSON.stringify(places));
      }
    });
  }

  /** Forgets recordings that are gone. */
  keepOnly(names) {
    const gone = [...this.known().keys()].filter((name) => !names.has(name));
    if (gone.length) this.#transaction((db) => gone.forEach((name) => this.#forget(db, name)));
  }
  #forget(db, name) {
    const { changes } = db.prepare('DELETE FROM recordings WHERE name=?').run(name);
    if (changes) db.exec('DELETE FROM pieces WHERE id NOT IN (SELECT piece FROM holds)');
  }
  #transaction(run) {
    const db = this.#open;
    db.exec('BEGIN IMMEDIATE');
    try {
      run(db);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }

  /**
   * Every text that holds one of `spellings` as `test(text, isBytes)` sees it, which has the last word:
   * calls `use({ id: of the recording, places, hit })`.
   */
  search(spellings, test, use) {
    const db = this.#open;
    const may = mayHold(spellings);
    const candidates = [];
    for (const { id, bits } of db.prepare('SELECT id, bits FROM pieces').iterate()) if (may(bits)) candidates.push(id);
    const bodyOf = db.prepare('SELECT body FROM pieces WHERE id=?');
    const holdersOf = db.prepare('SELECT recording id, places FROM holds WHERE piece=?');
    for (const piece of candidates) {
      const row = bodyOf.get(piece);
      if (!row) continue; // Another program has just forgotten it.
      const { isBytes, texts } = unpacked(row.body);
      const hits = texts.map((text) => test(text, isBytes));
      if (!hits.some(Boolean)) continue;
      for (const { id, places } of holdersOf.all(piece)) {
        const all = JSON.parse(places);
        hits.forEach((hit, n) => hit && use({ id, places: all[n], hit }));
      }
    }
    return { pieces: candidates.length };
  }
}

// The same texts in the same order are the same piece, wherever they stand.
function pieceOf(list, isBytes) {
  const texts = list.map((l) => l.text);
  const all = JSON.stringify({ isBytes, texts });
  return {
    digest: createHash('sha256').update(all).digest('hex'),
    bits: bitsOf(texts),
    body: deflateRawSync(all, FAST),
    places: list.map((l) => l.places),
  };
}
