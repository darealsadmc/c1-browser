import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Asker } from './asker.js';

const SCHEMA = `
PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
CREATE TABLE IF NOT EXISTS instances(id INTEGER PRIMARY KEY, label TEXT, url TEXT, started TEXT, ended TEXT, browser TEXT, config TEXT, cookies TEXT);
CREATE TABLE IF NOT EXISTS requests(id INTEGER PRIMARY KEY, instance INTEGER REFERENCES instances(id), target TEXT, url TEXT, method TEXT, type TEXT,
  req_headers TEXT, req_body TEXT, initiator TEXT, status INTEGER, resp_headers TEXT, resp_body TEXT, mime TEXT, error TEXT);
CREATE TABLE IF NOT EXISTS scripts(id INTEGER PRIMARY KEY, instance INTEGER REFERENCES instances(id), target TEXT, url TEXT, kind TEXT, hash TEXT, stack TEXT, line INTEGER, col INTEGER, world TEXT, failed INTEGER, maker INTEGER);
CREATE TABLE IF NOT EXISTS frames(id INTEGER PRIMARY KEY, instance INTEGER REFERENCES instances(id), url TEXT, direction TEXT, opcode INTEGER, body TEXT);
CREATE TABLE IF NOT EXISTS small_bodies(hash TEXT PRIMARY KEY, bytes BLOB) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS gaps(id INTEGER PRIMARY KEY, instance INTEGER REFERENCES instances(id), what TEXT, detail TEXT);
CREATE TABLE IF NOT EXISTS notes(id INTEGER PRIMARY KEY, target TEXT, kind TEXT, text TEXT, refs TEXT, data TEXT, created TEXT, updated TEXT, state TEXT, tests TEXT, decided TEXT, history TEXT);
CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY, instance INTEGER REFERENCES instances(id), item INTEGER, data TEXT, UNIQUE(instance, item));
CREATE TABLE IF NOT EXISTS texts(id INTEGER PRIMARY KEY, instance INTEGER REFERENCES instances(id), target TEXT, url TEXT, title TEXT, taken TEXT, moment TEXT, hash TEXT);
CREATE TABLE IF NOT EXISTS names(id INTEGER PRIMARY KEY, kind TEXT, script TEXT, start INTEGER, stop INTEGER, opcode TEXT, name TEXT, note TEXT, refs TEXT, by TEXT, person INTEGER, created TEXT, code TEXT);
CREATE TABLE IF NOT EXISTS name_checks(id INTEGER PRIMARY KEY, of INTEGER REFERENCES names(id), by TEXT, person INTEGER, agrees INTEGER, why TEXT, created TEXT);
CREATE TABLE IF NOT EXISTS checked_code(id INTEGER PRIMARY KEY, name TEXT, by TEXT, created TEXT, code TEXT, target TEXT, rules TEXT, checks TEXT);
CREATE TABLE IF NOT EXISTS vm_shapes(id INTEGER PRIMARY KEY, script TEXT, start INTEGER, shapes TEXT, created TEXT);
CREATE TABLE IF NOT EXISTS programs(id INTEGER PRIMARY KEY, instance INTEGER, script TEXT, start INTEGER, program TEXT);
CREATE TABLE IF NOT EXISTS marks(id INTEGER PRIMARY KEY, uid TEXT UNIQUE, thing TEXT, color TEXT, text TEXT, about TEXT, by TEXT, person INTEGER, created TEXT);
CREATE INDEX IF NOT EXISTS req_inst ON requests(instance); CREATE INDEX IF NOT EXISTS scr_inst ON scripts(instance);`;

// Each row of these says whose it is, and `places` of a session all sites in it: src/hidden-places.js. The column is
// empty in what an earlier version saved.
const PLACED = ['events', 'scripts', 'requests', 'frames', 'texts'];
// What somebody made from sessions says of which places. HeldBack.mayTellMade() asks for it.
const MADE = ['notes', 'marks', 'names', 'checked_code'];

// A recording that did not say when it was made was once saved with the time 0 for every event.
const WITHOUT_TIMES = new Date(0).toISOString();
const NO_TIMES = 'saved without times: times and order of its events are wrong. Saving the recording again repairs it';

const LOCKED = 5; // SQLITE_BUSY
// SQLite waits for other programs by itself, except while a new store gets its journal.
function patiently(run) {
  for (let tries = 100; ; tries--) {
    try {
      return run();
    } catch (e) {
      if (e.errcode !== LOCKED || !tries) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
}

const SMALL = 4096; // Bytes of a message that is kept in the database
const AT_ONCE = 500; // Messages in one transaction, so that nobody else waits long
const digestOf = (bytes) => createHash('sha256').update(bytes).digest('hex');
const sizeOf = (file) => fs.statSync(file, { throwIfNoEntry: false })?.size;
// A file with the name is always complete: when the disk is full, only one with another name is cut.
function writeWhole(file, bytes) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const draft = `${file}.${randomUUID()}`;
  try {
    fs.writeFileSync(draft, bytes);
    fs.renameSync(draft, file);
  } catch (e) {
    fs.rmSync(draft, { force: true });
    // Another program can have written the same body meanwhile, and Windows replaces no file that somebody reads.
    if (sizeOf(file) !== bytes.byteLength) throw e;
  }
}

// SQLite holds metadata; bodies are files named by SHA-256, so identical bytes are stored once.
export class Store {
  #asker; // Leaves out what the one who asks may not see
  constructor(dir) {
    this.dir = dir;
    fs.mkdirSync(path.join(dir, 'blobs'), { recursive: true });
    this.db = new DatabaseSync(path.join(dir, 'c1.sqlite'));
    this.db.exec('PRAGMA busy_timeout = 10000'); // A model's server and a command can use the same store.
    patiently(() => this.db.exec(SCHEMA));
    // Stores of earlier versions lack these.
    this.#columns('scripts', { line: 'INTEGER', col: 'INTEGER', world: 'TEXT', failed: 'INTEGER', maker: 'INTEGER' });
    this.#columns('notes', { state: 'TEXT', tests: 'TEXT', decided: 'TEXT', history: 'TEXT' });
    for (const table of MADE) this.#columns(table, { place: 'TEXT' });
    this.#columns('names', { uid: 'TEXT' });
    this.#columns('name_checks', { uid: 'TEXT', named: 'TEXT' });
    this.#columns('instances', { places: 'TEXT' });
    this.#columns('requests', { moments: 'TEXT' });
    for (const table of PLACED) this.#columns(table, { place: 'TEXT' });
    this.#asker = new Asker(this.db, PLACED);
    this.db.exec(
      'CREATE UNIQUE INDEX IF NOT EXISTS names_uid ON names(uid); CREATE UNIQUE INDEX IF NOT EXISTS checks_uid ON name_checks(uid);',
    );
  }
  #columns(table, wanted) {
    const missing = () => {
      const has = new Set(this.all(`PRAGMA table_info(${table})`).map((c) => c.name));
      return Object.entries(wanted).filter(([c]) => !has.has(c));
    };
    if (!missing().length) return;
    // Another program can add the same ones right now, so it is asked again when nobody else can write.
    patiently(() => this.db.exec('BEGIN IMMEDIATE'));
    try {
      for (const [c, type] of missing()) this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${c} ${type}`);
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
  insert(table, row) {
    const k = Object.keys(row);
    return Number(
      this.db
        .prepare(`INSERT INTO main.${table}(${k}) VALUES(${k.map(() => '?')})`)
        .run(...k.map((x) => row[x] ?? null)).lastInsertRowid,
    );
  }
  update(table, id, row) {
    const k = Object.keys(row);
    this.db
      .prepare(`UPDATE main.${table} SET ${k.map((x) => `${x}=?`)} WHERE id=?`)
      .run(...k.map((x) => row[x] ?? null), id);
  }
  // Items of a live session change while they are being watched (a request gets its answer), so each is written again
  // as a whole. `placeOf(item)` says whose it is.
  saveEvents(instance, items, placeOf = () => undefined) {
    const put = this.db.prepare(
      'INSERT INTO main.events(instance,item,data,place) VALUES(?,?,?,?) ON CONFLICT(instance,item) DO UPDATE SET data=excluded.data, place=excluded.place',
    );
    const place = (i) => {
      const sites = placeOf(i);
      return sites ? JSON.stringify(sites) : null;
    };
    this.db.exec('BEGIN');
    try {
      for (const i of items) put.run(instance, i.id, JSON.stringify(i), place(i));
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
  all(sql, ...args) {
    this.#asker?.begin(); // There is none yet while a store of an earlier version gets its columns
    return this.db.prepare(sql).all(...args);
  }
  /** What `run` and all it calls read here is left out as src/asker.js says, for the sites that `hidden()` gives. */
  askedBy(hidden, run) {
    return this.#asker.during(hidden, run);
  }
  /**
   * What `run` reads is whole again. For the few places that sort the rows themselves; test/one-decision.test.js names
   * them.
   */
  whole(run) {
    return this.#asker.during(undefined, run);
  }
  #file(hash) {
    return path.join(this.dir, 'blobs', hash.slice(0, 2), hash);
  }
  put(body) {
    const bytes = typeof body === 'string' ? Buffer.from(body) : body;
    const hash = digestOf(bytes),
      file = this.#file(hash);
    if (sizeOf(file) !== bytes.byteLength) writeWhole(file, bytes);
    return hash;
  }
  /**
   * Rows of `frames`, each with `bytes`. A session can have 100,000 messages, so small ones get no file of their own.
   */
  putFrames(frames) {
    const rows = frames.map(({ bytes, ...row }) => {
      const isSmall = bytes.length <= SMALL;
      return { row: { ...row, body: isSmall ? digestOf(bytes) : this.put(bytes) }, small: isSmall && bytes };
    });
    const keep = this.db.prepare('INSERT OR IGNORE INTO main.small_bodies(hash, bytes) VALUES(?,?)');
    for (let from = 0; from < rows.length; from += AT_ONCE)
      this.#together(() => {
        for (const { row, small } of rows.slice(from, from + AT_ONCE)) {
          if (small) keep.run(row.body, small);
          this.insert('frames', row);
        }
      });
  }
  #together(run) {
    patiently(() => this.db.exec('BEGIN IMMEDIATE'));
    try {
      run();
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
  #lastScript = {};
  // The text of a script and where it begins in its file. Asked for again and again, so the last one is kept.
  script(id) {
    if (id === undefined || id === this.#lastScript.id) return id === undefined ? undefined : this.#lastScript;
    const row = this.all('SELECT id, hash, line, col AS column FROM scripts WHERE id=?', id)[0];
    if (!row) return undefined;
    this.#lastScript = { ...row, source: this.get(row.hash).toString('utf8') };
    return this.#lastScript;
  }
  get(hash) {
    if (hash) this.#asker.mayRead(hash);
    if (!hash) return Buffer.alloc(0);
    try {
      return fs.readFileSync(this.#file(hash));
    } catch (e) {
      const small = this.db.prepare('SELECT bytes FROM main.small_bodies WHERE hash=?').get(hash);
      if (e.code !== 'ENOENT' || !small) throw e;
      return Buffer.from(small.bytes);
    }
  }
  /** What is known to be missing in a session: [{ what, detail }]. */
  gapsOf(id) {
    const gaps = this.all('SELECT what, detail FROM gaps WHERE instance=?', id);
    const [untimed] = this.all('SELECT id FROM instances WHERE id=? AND ended=?', id, WITHOUT_TIMES);
    return untimed ? [...gaps, { what: 'recording', detail: NO_TIMES }] : gaps;
  }
  instance(id) {
    const row = this.db.prepare('SELECT * FROM instances WHERE id=?').get(id);
    if (!row) throw new Error(`No instance ${id}; recordings lists the saved sessions`);
    return row;
  }
  // One session with all it needs, into another store. Returns its number there.
  copyInstance(id, to) {
    const { id: _, ...row } = this.instance(id);
    const instance = to.insert('instances', row);
    const ids = new Map(); // Of the scripts, for the numbers of their makers
    for (const table of ['requests', 'scripts']) {
      for (const { id: _old, ...r } of this.all(`SELECT * FROM main.${table} WHERE instance=? ORDER BY id`, id)) {
        for (const hash of [r.req_body, r.resp_body, r.hash]) if (hash) to.put(this.get(hash));
        const copy = to.insert(table, { ...r, instance, ...(r.maker && { maker: ids.get(r.maker) }) });
        if (table === 'scripts') ids.set(_old, copy);
      }
    }
    const { tape, order, unkept } = JSON.parse(row.config ?? '{}');
    for (const hash of [tape, order, unkept]) if (hash) to.put(this.get(hash));
    return instance;
  }
  search(text) {
    const seen = new Map(),
      has = (h) => {
        if (!h) return false;
        if (!seen.has(h)) seen.set(h, this.get(h).includes(text));
        return seen.get(h);
      };
    const hits = [];
    for (const r of this.all('SELECT * FROM requests'))
      for (const f of ['url', 'req_headers', 'resp_headers', 'req_body', 'resp_body'])
        if (f.endsWith('_body') ? has(r[f]) : r[f]?.includes(text))
          hits.push({ instance: r.instance, in: f, id: r.id, url: r.url });
    for (const s of this.all('SELECT * FROM scripts'))
      if (has(s.hash)) hits.push({ instance: s.instance, in: `script:${s.kind}`, id: s.id, url: s.url });
    for (const w of this.all('SELECT * FROM frames'))
      if (has(w.body)) hits.push({ instance: w.instance, in: `ws:${w.direction}`, id: w.id, url: w.url });
    // Quotes and line breaks are escaped in the stored form, so look for the escaped text first and then in the values
    // alone.
    const within = (v) =>
      typeof v === 'string' ? v.includes(text) : !!v && typeof v === 'object' && Object.values(v).some(within);
    for (const e of this.all('SELECT * FROM events WHERE instr(data, ?)', JSON.stringify(text).slice(1, -1))) {
      const { kind, group, page, ...x } = JSON.parse(e.data);
      if (within(x)) hits.push({ instance: e.instance, in: `event:${kind}`, id: e.id, url: x.url ?? x.who?.url ?? '' });
    }
    return hits;
  }
  close() {
    this.db.close();
  }

  // For what is only needed for a while. `remove` takes the whole folder away.
  static temporary() {
    return new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'c1-store-')));
  }
  remove() {
    this.close();
    fs.rmSync(this.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}
